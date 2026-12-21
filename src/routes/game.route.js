import {Router} from "express";
import {
  createGame,
  getGame,
  joinGame,
  leaveGame,
  stopGame,
  streamLobby,
} from "../controllers/game.controller.js";
import { verifyToken } from "../middleware/auth.middleware.js";
import { validate } from "../middleware/validate.middleware.js";
import {createGameSchema,joinGameSchema} from  "../validators/game.validator.js";




const gameRouter = Router();



gameRouter.post('/create', verifyToken,validate(createGameSchema),createGame);
gameRouter.get('/:gameId/events', verifyToken, streamLobby);
gameRouter.get('/:gameId', verifyToken, getGame);
gameRouter.post("/join", verifyToken, validate(joinGameSchema), joinGame);
gameRouter.post("/:gameId/leave", verifyToken, leaveGame);
gameRouter.post("/:gameId/stop", verifyToken, stopGame);


export default gameRouter;