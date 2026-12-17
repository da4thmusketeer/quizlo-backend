import { prisma } from "../lib/prisma.js";
import crypto from "node:crypto";
import { generateId } from "../utils/id.util.js";
import {
    asyncHandler,
    BadRequestError,
    NotFoundError,
    ForbiddenError,
    ConflictError
} from "../utils/error.util.js";



// How long a new game session lives before it is considered stale
export const GAME_SESSION_TTL_MS = 2 * 60 * 60 * 1000; // 2 hours


export const CLOSED_STATUSES = ["Cancelled", "Expired"];

export const isGameClosed = (game) =>
    CLOSED_STATUSES.includes(game.status) ||
    (game.expiresAt !== null && game.expiresAt < new Date());




export async function generateRoomCode() {
    // Retry loop: try up to 5 times to find an unused PIN
    for (let i = 0; i < 5; i++) {
        const code = String(crypto.randomInt(100000, 1000000)); // 6 digits


        // Generate a cryptographically secure random integer between
        // 100000 and 999999 (inclusive of 100000, exclusive of 1000000),
        // then convert it to a string → always a 6-digit PIN like "482913"
        const existing = await prisma.gameSession.findUnique({
            where: { roomCode: code },
            select: { id: true },
        });

        if (!existing) return code;
    }
    throw new Error("ROOM_CODE_FAILED");
}




const createGame = asyncHandler(async (req, res) => {
    const hostId = req.user.id;
    const { quizId, roomName, pace, timePerQuestion, maxPlayers, quizName, hostName } = req.body;

    // Verify if quiz and host exist
    const [quiz, host] = await Promise.all([
        prisma.quiz.findUnique({ where: { id: quizId } }),
        prisma.user.findUnique({ where: { id: hostId } }),
    ]);
    if (!quiz) throw new Error("QUIZ_NOT_FOUND");

    async function createGameSession(data) {
        for (let i = 0; i < 5; i++) {
            try {
                return await prisma.gameSession.create({
                    data: { ...data, roomCode: await generateRoomCode() },
                });
            } catch (err) {
                const isCodeCollision =
                    err.code === "P2002" && err.meta?.target?.includes("room_code");
                if (!isCodeCollision) throw err;
                // collision: loop and try a new code
            }
        }
        throw new Error("ROOM_CODE_FAILED");
    }

    const game = await createGameSession({
        id: generateId("game_sess"),
        roomName,
        pace,
        timePerQuestion,
        maxPlayers,
        quizName,
        hostName,
        quizId,
        hostId,
        expiresAt: new Date(Date.now() + GAME_SESSION_TTL_MS),
    });


    res.status(201).json({
        "message": "Game session created successfully",
        "success": true,
        data: {
            gameId: game.id,
            roomCode: game.roomCode,
            roomName: game.roomName,
            pace: game.pace,
            timePerQuestion: game.timePerQuestion,
            maxPlayers: game.maxPlayers,
            status: game.status,
            expiresAt: game.expiresAt,
        },
    });
});


const getGame = asyncHandler(async (req, res) => {
    const { gameId } = req.params;

    const game = await prisma.gameSession.findUnique({
        where: { id: gameId },
        include: { participants: true },
    });

    if (!game) throw new NotFoundError("GAME_NOT_FOUND");
    if (game.hostId !== req.user.id) throw new ForbiddenError("FORBIDDEN");

    res.status(200).json({
        success: true,
        data: {
            gameId: game.id,
            roomCode: game.roomCode,
            roomName: game.roomName,
            quizName: game.quizName,
            status: game.status,
            pace: game.pace,
            timePerQuestion: game.timePerQuestion,
            maxPlayers: game.maxPlayers,
            playersJoined: game.playersJoined,
            participants: game.participants.map((p) => ({
                id: p.id,
                participantName: p.participantName,
                participantAvatar: p.avatar,
            })),
        },
    });
});


const joinGame = asyncHandler(async (req, res) =>{
    const { roomCode } = req.body;
    const userId = req.user.id;

    const user = await prisma.user.findUnique({ where: { id: userId } });


    const game = await prisma.gameSession.findUnique({ where: { roomCode } });
    if (!game) {
        throw new NotFoundError("Invalid room code", { code: "GAME_NOT_FOUND" });
    }



    if (isGameClosed(game)){
        throw new ConflictError("Game is closed or expired", { code: "GAME_CLOSED" });
    }


    // Rejoin: same user gets their existing row back (refresh / reconnect)
    const existing = await prisma.gameSessionParticipant.findUnique({
        where: { sessionId_userId: { sessionId: game.id, userId } },
    });
    if (existing) {
        return res.status(200).json({
            success: true,
            message: "Rejoined game",
            data: {
                gameId: game.id,
                participantId: existing.id,
                participantName: existing.participantName,
                roomName: game.roomName,
            },
        });
    }

    if (game.status !== "Waiting") {
        throw new ConflictError("Game has already started", { code: "GAME_NOT_JOINABLE" });
    }

    try {
        const participant = await prisma.$transaction(async (tx) => {
            // Atomically claim a slot. Succeeds only if still Waiting,
            // not full, and not expired. Expiry itself is never modified.
            const claimed = await tx.gameSession.updateMany({
                where: {
                    id: game.id,
                    status: "Waiting",
                    playersJoined: { lt: game.maxPlayers },
                    OR: [{ expiresAt: null }, { expiresAt: { gt: new Date() } }],
                },
                data: { playersJoined: { increment: 1 } },
            });
            if (claimed.count === 0) {
                throw new ConflictError("Game is full, started or expired", {
                    code: "GAME_UNAVAILABLE",
                });
            }

            return tx.gameSessionParticipant.create({
                data: {
                    sessionId: game.id,
                    participantName: user.username,
                    avatar: user.profilePicture ,
                    userId,
                },
            });
        });

        return res.status(201).json({
            success: true,
            message: "Joined game successfully",
            data: {
                gameId: game.id,
                participantId: participant.id,
                participantName: participant.participantName,
                roomName: game.roomName,
            },
        });
    } catch (err) {
        // Only constraint left is [sessionId, userId]: same user raced two requests
        if (err.code === "P2002") {
            throw new ConflictError("You already joined this game", {
                code: "ALREADY_JOINED",
            });
        }
        throw err;
    }



} )


export {createGame, getGame, joinGame};




