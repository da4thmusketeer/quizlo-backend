// validators/game.validator.js
import { z } from "zod";

const MAX_POSTGRES_INT = 2_147_483_647;

export const createGameSchema = z.object({
  quizId: z.string().trim().min(1, "Quiz ID is required"),
  roomName: z.string().trim().min(1, "Room name is required"),
  quizName: z.string().trim().min(1, "Quiz name is required"),
  hostName: z.string().trim().min(1, "Host name is required"),
  pace: z.enum(["Host", "Automatic"]).default("Host"),
  timePerQuestion: z.unknown().optional(),
  maxPlayers: z.number().int().positive().optional(),
}).superRefine((game, ctx) => {
  if (
    game.pace === "Automatic" &&
    (typeof game.timePerQuestion !== "number" ||
      !Number.isInteger(game.timePerQuestion) ||
      game.timePerQuestion <= 0 ||
      game.timePerQuestion > MAX_POSTGRES_INT)
  ) {
    ctx.addIssue({
      code: "custom",
      path: ["timePerQuestion"],
      message: `Time per question must be a positive integer no greater than ${MAX_POSTGRES_INT} seconds for automatic pace`,
    });
  }
}).transform((game) => ({
  ...game,
  timePerQuestion: game.pace === "Automatic" ? game.timePerQuestion : null,
}));


export const joinGameSchema = z
    .object({
      roomCode: z.string().trim().regex(/^\d{6}$/, "Room code must be 6 digits"),
    })
    .strict();

