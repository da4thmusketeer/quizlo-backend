import { test } from "node:test";
import assert from "node:assert/strict";
import { createGameSchema } from "./game.validator.js";

const validGame = {
  quizId: "quiz_1",
  roomName: "Game night",
  quizName: "Trivia",
  hostName: "Host",
};

test("accepts required fields and optional game settings", () => {
  const hostGame = createGameSchema.parse(validGame);
  assert.equal(hostGame.pace, "Host");
  assert.equal(hostGame.timePerQuestion, null);

  const automaticGame = createGameSchema.parse({
    ...validGame,
    pace: "Automatic",
    timePerQuestion: 30,
    maxPlayers: 10,
  });
  assert.equal(automaticGame.timePerQuestion, 30);
});

test("rejects missing or blank required fields", () => {
  for (const field of Object.keys(validGame)) {
    assert.equal(createGameSchema.safeParse({ ...validGame, [field]: undefined }).success, false);
    assert.equal(createGameSchema.safeParse({ ...validGame, [field]: "  " }).success, false);
  }
});

test("rejects invalid game settings", () => {
  for (const maxPlayers of [0, -1, 1.5, "10"]) {
    assert.equal(createGameSchema.safeParse({ ...validGame, maxPlayers }).success, false);
  }
  assert.equal(createGameSchema.safeParse({ ...validGame, pace: "invalid" }).success, false);
});

test("requires a positive PostgreSQL integer duration for automatic pace", () => {
  for (const timePerQuestion of [undefined, null, 0, -1, 1.5, "30", 2_147_483_648]) {
    assert.equal(
      createGameSchema.safeParse({ ...validGame, pace: "Automatic", timePerQuestion }).success,
      false,
    );
  }

  assert.equal(
    createGameSchema.safeParse({ ...validGame, pace: "Automatic", timePerQuestion: 2_147_483_647 }).success,
    true,
  );
});

test("normalizes irrelevant host-pace durations to null", () => {
  assert.equal(
    createGameSchema.parse({ ...validGame, pace: "Host", timePerQuestion: 30 }).timePerQuestion,
    null,
  );
  assert.equal(
    createGameSchema.parse({ ...validGame, timePerQuestion: "ignored" }).timePerQuestion,
    null,
  );
});