import {Router} from "express";
import {createGame, getGame} from '../controllers/game.controller.js';
import { verifyToken } from "../middleware/auth.middleware.js";
import { validate } from "../middleware/validate.middleware.js";
import {createGameSchema} from  "../validators/game.validator.js";




const gameRouter = Router();



gameRouter.post('/create', verifyToken,validate(createGameSchema),createGame);
gameRouter.get('/:gameId', verifyToken, getGame);


export default gameRouter;