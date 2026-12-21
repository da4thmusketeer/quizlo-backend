import { test } from "node:test";
import assert from "node:assert/strict";
import { prisma } from "../lib/prisma.js";
import { buildSnapshot, createGame, getGame, joinGame } from "./game.controller.js";
import gameRouter from "../routes/game.route.js";

test("creates a session using the validated body and authenticated host", async (t) => {
    const body = {
        quizId: "quiz_1",
        roomName: "Game night",
        quizName: "Trivia",
        hostName: "Host",
        pace: "Automatic",
        timePerQuestion: 30,
        maxPlayers: 10,
        hostParticipates: false,
    };
    const quiz = prisma.quiz;
    const user = prisma.user;
    const gameSession = prisma.gameSession;
    const originalQuiz = quiz.findUnique;
    const originalUser = user.findUnique;
    const originalFindSession = gameSession.findUnique;
    const originalCreateSession = gameSession.create;
    t.after(() => {
        quiz.findUnique = originalQuiz;
        user.findUnique = originalUser;
        gameSession.findUnique = originalFindSession;
        gameSession.create = originalCreateSession;
    });
    quiz.findUnique = async ({ where }) => {
        assert.deepEqual(where, { id: body.quizId });
        return { id: body.quizId };
    };
    user.findUnique = async () => ({ id: "host_1" });
    gameSession.findUnique = async () => null;
    gameSession.create = async ({ data }) => {
        assert.equal(data.quizId, body.quizId);
        assert.equal(data.hostId, "host_1");
        for (const field of ["roomName", "quizName", "hostName", "pace", "timePerQuestion", "maxPlayers", "hostParticipates"]) {
            assert.equal(data[field], body[field]);
        }
        assert.match(data.roomCode, /^\d{6}$/);
        return { ...data, status: "Waiting" };
    };

    const result = await new Promise((resolve, reject) => {
        const res = {
            status(code) { this.statusCode = code; return this; },
            json(payload) { resolve({ status: this.statusCode, payload }); },
        };
        createGame({ user: { id: "host_1" }, body }, res, reject);
    });
    assert.equal(result.status, 201);
    assert.equal(result.payload.data.roomName, body.roomName);
    assert.equal(result.payload.data.timePerQuestion, body.timePerQuestion);
    assert.equal(result.payload.data.hostParticipates, body.hostParticipates);
});

test("registers the authenticated game lookup route", () => {
    const route = gameRouter.stack.find((layer) => layer.route?.path === "/:gameId")?.route;
    assert.ok(route?.methods.get);
    assert.deepEqual(route.stack.map((layer) => layer.name), ["verifyToken", "<anonymous>"]);
});

test("getGame returns participant names and reports missing or forbidden games", async (t) => {
    const gameSession = prisma.gameSession;
    const originalFindSession = gameSession.findUnique;
    t.after(() => { gameSession.findUnique = originalFindSession; });

    const invoke = () => new Promise((resolve) => {
        const res = {
            status(code) { this.statusCode = code; return this; },
            json(payload) { resolve({ status: this.statusCode, payload }); },
        };
        getGame({ params: { gameId: "game_1" }, user: { id: "host_1" } }, res, (error) => resolve({ error }));
    });

    gameSession.findUnique = async () => null;
    assert.equal((await invoke()).error.statusCode, 404);

    gameSession.findUnique = async () => ({ hostId: "other_host" });
    assert.equal((await invoke()).error.statusCode, 403);

    gameSession.findUnique = async ({ where, include }) => {
        assert.deepEqual(where, { id: "game_1" });
        assert.deepEqual(include, { participants: true });
        return {
            id: "game_1",
            hostId: "host_1",
            hostName: "Host",
            timePerQuestion: 30,
            hostParticipates: true,
            participants: [
                { id: "player_host", userId: "host_1", participantName: "Host" },
                { id: "player_1", userId: "user_2", participantName: "Player" },
            ],
        };
    };
    const result = await invoke();
    assert.equal(result.status, 200);
    assert.equal(result.payload.data.hostName, "Host");
    assert.equal(result.payload.data.timePerQuestion, 30);
    assert.equal(result.payload.data.hostParticipates, true);
    assert.deepEqual(result.payload.data.participants, [
        { id: "player_host", participantName: "Host", participantAvatar: undefined, isHost: true },
        { id: "player_1", participantName: "Player", participantAvatar: undefined, isHost: false },
    ]);
});

test("buildSnapshot includes hostName and isHost on each participant", async (t) => {
    const gameSession = prisma.gameSession;
    const originalFindSession = gameSession.findUnique;
    t.after(() => { gameSession.findUnique = originalFindSession; });

    gameSession.findUnique = async () => ({
        id: "game_1",
        hostId: "host_1",
        hostName: "Host",
        roomName: "Room",
        status: "Waiting",
        maxPlayers: 10,
        playersJoined: 2,
        expiresAt: null,
        participants: [
            { id: "player_host", userId: "host_1", participantName: "Host", avatar: "a.png" },
            { id: "player_1", userId: "user_2", participantName: "Player", avatar: null },
        ],
    });

    const { message, status } = await buildSnapshot("game_1");
    assert.equal(status, "Waiting");
    const dataLine = message.split("\n").find((line) => line.startsWith("data: "));
    const payload = JSON.parse(dataLine.slice("data: ".length));
    assert.equal(payload.hostName, "Host");
    assert.deepEqual(payload.participants, [
        { id: "player_host", participantName: "Host", participantAvatar: "a.png", isHost: true },
        { id: "player_1", participantName: "Player", participantAvatar: null, isHost: false },
    ]);
});

test("joinGame rejects host when hostParticipates is false and allows host when true", async (t) => {
    const user = prisma.user;
    const gameSession = prisma.gameSession;
    const participant = prisma.gameSessionParticipant;
    const originalUser = user.findUnique;
    const originalFindSession = gameSession.findUnique;
    const originalFindParticipant = participant.findUnique;
    const originalTransaction = prisma.$transaction;

    t.after(() => {
        user.findUnique = originalUser;
        gameSession.findUnique = originalFindSession;
        participant.findUnique = originalFindParticipant;
        prisma.$transaction = originalTransaction;
    });

    const invoke = () => new Promise((resolve) => {
        const res = {
            status(code) { this.statusCode = code; return this; },
            json(payload) { resolve({ status: this.statusCode, payload }); },
        };
        joinGame({ user: { id: "host_1" }, body: { roomCode: "123456" } }, res, (error) => resolve({ error }));
    });

    user.findUnique = async () => ({ id: "host_1", username: "HostUser", profilePicture: null });

    // Case 1: hostParticipates === false -> 403 HOST_NOT_PARTICIPATING
    gameSession.findUnique = async () => ({
        id: "game_1",
        hostId: "host_1",
        hostParticipates: false,
        status: "Waiting",
        expiresAt: null,
        maxPlayers: 10,
        roomName: "Room",
    });
    const blocked = await invoke();
    assert.equal(blocked.error.statusCode, 403);
    assert.equal(blocked.error.details?.code, "HOST_NOT_PARTICIPATING");

    // Case 2: hostParticipates === true and already joined -> 200
    gameSession.findUnique = async () => ({
        id: "game_1",
        hostId: "host_1",
        hostParticipates: true,
        status: "Waiting",
        expiresAt: null,
        maxPlayers: 10,
        roomName: "Room",
    });
    participant.findUnique = async () => ({ id: "part_1", participantName: "HostUser" });
    const rejoined = await invoke();
    assert.equal(rejoined.status, 200);
    assert.equal(rejoined.payload.data.participantId, "part_1");

    // Case 3: hostParticipates === true and not yet joined -> 201
    participant.findUnique = async () => null;
    prisma.$transaction = async (fn) => fn({
        gameSession: {
            updateMany: async () => ({ count: 1 }),
        },
        gameSessionParticipant: {
            create: async ({ data }) => ({ id: "part_1", ...data }),
        },
    });
    const joined = await invoke();
    assert.equal(joined.status, 201);
    assert.equal(joined.payload.data.participantId, "part_1");
    assert.equal(joined.payload.data.participantName, "HostUser");
});