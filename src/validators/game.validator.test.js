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
  const hostGame = createGameSchema.parse({
    ...validGame,
    hostParticipates: false,
  });
  assert.equal(hostGame.hostParticipates, false);
  assert.equal(hostGame.pace, "Host");
  assert.equal(hostGame.timePerQuestion, null);

  const defaultParticipatingGame = createGameSchema.parse({
    ...validGame,
    timePerQuestion: 30,
  });
  assert.equal(defaultParticipatingGame.hostParticipates, true);
  assert.equal(defaultParticipatingGame.pace, "Automatic");
  assert.equal(defaultParticipatingGame.timePerQuestion, 30);

  const automaticGame = createGameSchema.parse({
    ...validGame,
    hostParticipates: false,
    pace: "Automatic",
    timePerQuestion: 30,
    maxPlayers: 10,
  });
  assert.equal(automaticGame.hostParticipates, false);
  assert.equal(automaticGame.timePerQuestion, 30);
});

test("rejects missing or blank required fields", () => {
  for (const field of Object.keys(validGame)) {
    assert.equal(
      createGameSchema.safeParse({ ...validGame, timePerQuestion: 30, [field]: undefined }).success,
      false,
    );
    assert.equal(
      createGameSchema.safeParse({ ...validGame, timePerQuestion: 30, [field]: "  " }).success,
      false,
    );
  }
});

test("rejects invalid game settings", () => {
  for (const maxPlayers of [0, -1, 1.5, "10"]) {
    assert.equal(createGameSchema.safeParse({ ...validGame, timePerQuestion: 30, maxPlayers }).success, false);
  }
  assert.equal(createGameSchema.safeParse({ ...validGame, timePerQuestion: 30, pace: "invalid" }).success, false);
  assert.equal(
    createGameSchema.safeParse({ ...validGame, timePerQuestion: 30, hostParticipates: "true" }).success,
    false,
  );
});

test("rejects Host pace when hostParticipates is true (explicit or default)", () => {
  assert.equal(
    createGameSchema.safeParse({ ...validGame, pace: "Host" }).success,
    false,
  );
  assert.equal(
    createGameSchema.safeParse({ ...validGame, hostParticipates: true, pace: "Host", timePerQuestion: 30 }).success,
    false,
  );
});

test("requires an integer duration between 5 and 180 for automatic pace", () => {
  for (const timePerQuestion of [undefined, null, 0, 4, 181, -1, 1.5, "30"]) {
    assert.equal(
      createGameSchema.safeParse({ ...validGame, pace: "Automatic", timePerQuestion }).success,
      false,
    );
    assert.equal(
      createGameSchema.safeParse({ ...validGame, hostParticipates: false, pace: "Automatic", timePerQuestion }).success,
      false,
    );
  }

  for (const timePerQuestion of [5, 30, 180]) {
    assert.equal(
      createGameSchema.safeParse({ ...validGame, pace: "Automatic", timePerQuestion }).success,
      true,
    );
    assert.equal(
      createGameSchema.safeParse({ ...validGame, hostParticipates: false, pace: "Automatic", timePerQuestion }).success,
      true,
    );
  }
});

test("normalizes irrelevant host-pace durations to null when hostParticipates is false", () => {
  assert.equal(
    createGameSchema.parse({ ...validGame, hostParticipates: false, pace: "Host", timePerQuestion: 30 }).timePerQuestion,
    null,
  );
  assert.equal(
    createGameSchema.parse({ ...validGame, hostParticipates: false, timePerQuestion: "ignored" }).timePerQuestion,
    null,
  );
});