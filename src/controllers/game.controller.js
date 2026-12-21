import { prisma } from "../lib/prisma.js";
import crypto from "node:crypto";
import { generateId } from "../utils/id.util.js";
import {
  asyncHandler,
  BadRequestError,
  NotFoundError,
  ForbiddenError,
  ConflictError,
} from "../utils/error.util.js";

// How long a new game session lives before it is considered stale.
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

// gameId -> Set of open responses. In memory, so this works for ONE server process.
const lobbies = new Map();

// gameId -> last queued publish, so snapshots are always sent in order
const queues = new Map();

const HEARTBEAT_MS = 25 * 1000;

function formatParticipants(participants, hostId) {
  return (participants ?? []).map((p) => ({
    id: p.id,
    participantName: p.participantName,
    participantAvatar: p.avatar,
    isHost: Boolean(hostId && p.userId === hostId),
  }));
}

// It reads the game and its players from the database and writes up a "current state of the lobby" message.
// The message has the room name, status, how many players have joined and the player list.
// It returns that message and the status.
export async function buildSnapshot(gameId) {
  const game = await prisma.gameSession.findUnique({
    where: { id: gameId },
    include: { participants: true },
  });

  // Check if the game has an expiration date AND that date is in the past.
  // Both conditions must be met for the game to be considered expired.
  const expired = game?.expiresAt && game.expiresAt < new Date();

  // Determine the  status of the game session
  const status = !game
    ? "Cancelled"
    : expired && game.status !== "Cancelled"
      ? "Expired"
      : game.status;

  const payload = {
    gameId,
    status,
    roomName: game?.roomName,
    hostName: game?.hostName,
    maxPlayers: game?.maxPlayers,
    playersJoined: game?.playersJoined,
    participants: formatParticipants(game?.participants, game?.hostId),
  };
  const message = `event: lobby\ndata: ${JSON.stringify(payload)}\n\n`;
  return { message, status };
}

// Sends the current state to every client listening to a lobby
async function sendSnapshot(gameId) {
  // lobbies.get() looks up everyone currently watching that lobby.
  // lobbies is a map with key "gameId" and value of set of response objects (SSE connections )
  // sample of what lobbies looks like. lobbies = Map { gameId => Set { response1, response2, response3 } } eg.  lobbies = Map { "game_A" => Set{res1, res2},  "game_B" => {res1, res2, res3, res4}}
  // Each response object is a live Node.js ServerResponse (Express res) object. It's the open HTTP stream back to one specific browser tab.
  // The response object is NOT user identity, names, or avatars. It is purely transport handles. So you cannot derive that a response object belongs to "alice".
  // Sample of what a response object looks like is shown below:
  // {

  //   writableEnded: false,
  //   headersSent: true,
  //   statusCode: 200,

  //   socket: {
  //     remoteAddress: "203.0.113.42",
  //     remotePort: 51234,
  //     writable: true,
  //   },

  //   write: [Function],
  //   end:   [Function],
  //   flushHeaders: [Function],
  //   on:    [Function],
  // }

  const clients = lobbies.get(gameId);
  if (!clients) return; // nobody is listening

  const { message, status } = await buildSnapshot(gameId);

  for (const res of clients) {
    if (res.writableEnded) continue;
    res.write(message);
    // The lobby is over once the game leaves "Waiting"
    if (status !== "Waiting") res.end();
  }
}

// Queue a snapshot broadcast so updates for one game are always sent in order
export function publish(gameId) {
  const prev = queues.get(gameId) ?? Promise.resolve();
  const next = prev
    .then(() => sendSnapshot(gameId))
    .catch((err) => {
      console.error("Failed to publish lobby update:", err);
    });
  queues.set(gameId, next);
  next.finally(() => {
    if (queues.get(gameId) === next) queues.delete(gameId);
  });
}

const streamLobby = asyncHandler(async (req, res) => {
  const { gameId } = req.params;
  const userId = req.user.id;

  const game = await prisma.gameSession.findUnique({
    where: { id: gameId },
    select: { id: true, hostId: true },
  });
  if (!game) throw new NotFoundError("GAME_NOT_FOUND");

  // Only the host or a participant may listen
  if (game.hostId !== userId) {
    const participant = await prisma.gameSessionParticipant.findUnique({
      where: { sessionId_userId: { sessionId: gameId, userId } },
      select: { id: true },
    });
    if (!participant) throw new ForbiddenError("FORBIDDEN");
  }

  const headers = {
    "Content-Type": "text/event-stream",
    "Cache-Control": "no-cache, no-transform",
    Connection: "keep-alive",
    "X-Accel-Buffering": "no",
  };
  // writeHead must not drop the CORS headers: echo the request origin (never *)
  const origin = req.headers.origin;
  if (origin) {
    headers["Access-Control-Allow-Origin"] = origin;
    headers["Access-Control-Allow-Credentials"] = "true";
    headers.Vary = "Origin";
  }
  res.writeHead(200, headers);
  res.flushHeaders();

  // Register before the first snapshot so no update is missed in between
  if (!lobbies.has(gameId)) lobbies.set(gameId, new Set());
  lobbies.get(gameId).add(res);

  const heartbeat = setInterval(() => {
    if (!res.writableEnded) res.write(": ping\n\n");
  }, HEARTBEAT_MS);

  req.on("close", () => {
    clearInterval(heartbeat);
    const clients = lobbies.get(gameId);
    if (!clients) return;
    clients.delete(res);
    if (clients.size === 0) lobbies.delete(gameId);
  });

  // Initial state goes only to this client
  try {
    const { message, status } = await buildSnapshot(gameId);
    if (!res.writableEnded) {
      res.write(message);
      if (status !== "Waiting") res.end();
    }
  } catch (err) {
    console.error("Failed to send initial lobby snapshot:", err);
    res.end();
  }
});

const createGame = asyncHandler(async (req, res) => {
  const hostId = req.user.id;
  const {
    quizId,
    roomName,
    pace,
    timePerQuestion,
    maxPlayers,
    quizName,
    hostName,
    hostParticipates,
  } = req.body;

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
    hostParticipates,
    quizName,
    hostName,
    quizId,
    hostId,
    expiresAt: new Date(Date.now() + GAME_SESSION_TTL_MS),
  });

  res.status(201).json({
    message: "Game session created successfully",
    success: true,
    data: {
      gameId: game.id,
      roomCode: game.roomCode,
      roomName: game.roomName,
      pace: game.pace,
      timePerQuestion: game.timePerQuestion,
      maxPlayers: game.maxPlayers,
      hostParticipates: game.hostParticipates,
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
      hostName: game.hostName,
      status: game.status,
      pace: game.pace,
      timePerQuestion: game.timePerQuestion,
      maxPlayers: game.maxPlayers,
      playersJoined: game.playersJoined,
      hostParticipates: game.hostParticipates,
      participants: formatParticipants(game.participants, game.hostId),
    },
  });
});

const joinGame = asyncHandler(async (req, res) => {
  const { roomCode } = req.body;
  const userId = req.user.id;

  const user = await prisma.user.findUnique({ where: { id: userId } });

  const game = await prisma.gameSession.findUnique({ where: { roomCode } });
  if (!game) {
    throw new NotFoundError("Invalid room code", { code: "GAME_NOT_FOUND" });
  }

  if (isGameClosed(game)) {
    throw new ConflictError("Game is closed or expired", {
      code: "GAME_CLOSED",
    });
  }

  if (userId === game.hostId && game.hostParticipates === false) {
    throw new ForbiddenError(
      "Host cannot join as a participant when hostParticipates is false",
      { code: "HOST_NOT_PARTICIPATING" },
    );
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
    throw new ConflictError("Game has already started", {
      code: "GAME_NOT_JOINABLE",
    });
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
          avatar: user.profilePicture,
          userId,
        },
      });
    });

    // send the update to all listeners of this lobby
    publish(game.id);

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
});

const leaveGame = asyncHandler(async (req, res) => {
  const { gameId } = req.params;
  const userId = req.user.id;

  const game = await prisma.gameSession.findUnique({
    where: { id: gameId },
    select: { id: true, hostId: true, status: true, expiresAt: true },
  });

  if (!game) {
    throw new NotFoundError("Game not found", { code: "GAME_NOT_FOUND" });
  }

  if (game.hostId === userId) {
    throw new ForbiddenError(
      "Host cannot leave their own game; stop the game instead",
      { code: "HOST_CANNOT_LEAVE" },
    );
  }

  if (game.status === "Completed" || isGameClosed(game)) {
    throw new ConflictError("Game has already ended", { code: "GAME_CLOSED" });
  }

  if (game.status === "Waiting") {
    await prisma.$transaction(async (tx) => {
      const deleted = await tx.gameSessionParticipant.deleteMany({
        where: { sessionId: gameId, userId },
      });

      if (deleted.count === 0) {
        throw new NotFoundError("You are not a participant in this game", {
          code: "PARTICIPANT_NOT_FOUND",
        });
      }

      await tx.gameSession.updateMany({
        where: { id: gameId, playersJoined: { gt: 0 } },
        data: { playersJoined: { decrement: 1 } },
      });
    });

    publish(gameId);
  } else {
    const updated = await prisma.gameSessionParticipant.updateMany({
      where: { sessionId: gameId, userId },
      data: { isConnected: false },
    });

    if (updated.count === 0) {
      throw new NotFoundError("You are not a participant in this game", {
        code: "PARTICIPANT_NOT_FOUND",
      });
    }
  }

  return res.status(200).json({
    success: true,
    message: "Left game successfully",
    data: { gameId },
  });
});

const stopGame = asyncHandler(async (req, res) => {
  const { gameId } = req.params;
  const userId = req.user.id;

  const game = await prisma.gameSession.findUnique({
    where: { id: gameId },
    select: { id: true, hostId: true, status: true, expiresAt: true },
  });

  if (!game) {
    throw new NotFoundError("Game not found", { code: "GAME_NOT_FOUND" });
  }

  if (game.hostId !== userId) {
    throw new ForbiddenError("Only the host can stop this game", {
      code: "FORBIDDEN",
    });
  }

  if (game.status === "Completed" || isGameClosed(game)) {
    throw new ConflictError("Game has already ended", {
      code: "GAME_ALREADY_ENDED",
    });
  }

  const endedAt = new Date();
  const updated = await prisma.gameSession.updateMany({
    where: {
      id: gameId,
      hostId: userId,
      status: { in: ["Waiting", "InProgress"] },
    },
    data: {
      status: "Cancelled",
      endedAt,
    },
  });

  if (updated.count === 0) {
    throw new ConflictError("Game has already ended", {
      code: "GAME_ALREADY_ENDED",
    });
  }

  publish(gameId);

  return res.status(200).json({
    success: true,
    message: "Game stopped successfully",
    data: {
      gameId,
      status: "Cancelled",
      endedAt,
    },
  });
});

export { createGame, getGame, joinGame, leaveGame, stopGame, streamLobby };
