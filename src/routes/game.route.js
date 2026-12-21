import {Router} from "express";
import {createGame, getGame, joinGame, streamLobby} from '../controllers/game.controller.js';
import { verifyToken } from "../middleware/auth.middleware.js";
import { validate } from "../middleware/validate.middleware.js";
import {createGameSchema,joinGameSchema} from  "../validators/game.validator.js";




const gameRouter = Router();



gameRouter.post('/create', verifyToken,validate(createGameSchema),createGame);
gameRouter.get('/:gameId/events', verifyToken, streamLobby);
gameRouter.get('/:gameId', verifyToken, getGame);
gameRouter.post("/join", verifyToken, validate(joinGameSchema), joinGame);


export default gameRouter;