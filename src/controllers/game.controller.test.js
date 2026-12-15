import { test } from "node:test";
import assert from "node:assert/strict";
import { prisma } from "../lib/prisma.js";
import { createGame, getGame } from "./game.controller.js";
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
        for (const field of ["roomName", "quizName", "hostName", "pace", "timePerQuestion", "maxPlayers"]) {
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
            timePerQuestion: 30,
            participants: [{ id: "player_1", participantName: "Player" }],
        };
    };
    const result = await invoke();
    assert.equal(result.status, 200);
    assert.equal(result.payload.data.timePerQuestion, 30);
    assert.deepEqual(result.payload.data.participants, [{ id: "player_1", participantName: "Player" }]);
});