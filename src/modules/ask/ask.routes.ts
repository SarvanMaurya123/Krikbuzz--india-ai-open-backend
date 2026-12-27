import { Router } from "express";
import { z } from "zod";
import { askMatch } from "./ask.service.js";
import { askQuestionSchema } from "./ask.validation.js";

export const askRouter = Router();

const matchIdSchema = z.string().trim().min(1).max(100);

askRouter.post("/:id/ask", async (req, res, next) => {
  try {
    const matchId = matchIdSchema.parse(req.params.id);
    const input = askQuestionSchema.parse(req.body);
    const actorKey = req.auth?.userId ?? req.ip ?? "anonymous";
    const result = await askMatch(matchId, input.question, actorKey);
    res.status(200).json(result);
  } catch (error) {
    next(error);
  }
});
