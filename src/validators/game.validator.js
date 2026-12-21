// validators/game.validator.js
import { z } from "zod";

const MIN_TIME_PER_QUESTION = 5;
const MAX_TIME_PER_QUESTION = 180;

export const createGameSchema = z.object({
  quizId: z.string().trim().min(1, "Quiz ID is required"),
  roomName: z.string().trim().min(1, "Room name is required"),
  quizName: z.string().trim().min(1, "Quiz name is required"),
  hostName: z.string().trim().min(1, "Host name is required"),
  hostParticipates: z.boolean().default(true),
  pace: z.enum(["Host", "Automatic"]).optional(),
  timePerQuestion: z.unknown().optional(),
  maxPlayers: z.number().int().positive().optional(),
}).superRefine((game, ctx) => {
  const effectivePace = game.pace ?? (game.hostParticipates ? "Automatic" : "Host");

  if (game.hostParticipates && effectivePace === "Host") {
    ctx.addIssue({
      code: "custom",
      path: ["pace"],
      message: "Pace must be Automatic when hostParticipates is true",
    });
  }

  if (
    effectivePace === "Automatic" &&
    (typeof game.timePerQuestion !== "number" ||
      !Number.isInteger(game.timePerQuestion) ||
      game.timePerQuestion < MIN_TIME_PER_QUESTION ||
      game.timePerQuestion > MAX_TIME_PER_QUESTION)
  ) {
    ctx.addIssue({
      code: "custom",
      path: ["timePerQuestion"],
      message: `Time per question must be an integer between ${MIN_TIME_PER_QUESTION} and ${MAX_TIME_PER_QUESTION} seconds for automatic pace`,
    });
  }
}).transform((game) => {
  const pace = game.pace ?? (game.hostParticipates ? "Automatic" : "Host");
  return {
    ...game,
    pace,
    timePerQuestion: pace === "Automatic" ? game.timePerQuestion : null,
  };
});


export const joinGameSchema = z
    .object({
      roomCode: z.string().trim().regex(/^\d{6}$/, "Room code must be 6 digits"),
    })
    .strict();


export const joinGameSchema = z
    .object({
      roomCode: z.string().trim().regex(/^\d{6}$/, "Room code must be 6 digits"),
    })
    .strict();

