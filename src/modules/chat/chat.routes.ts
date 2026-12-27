import { Router } from "express";
import { z } from "zod";
import { requireAuth } from "../../middleware/require-auth.js";
import { postChatMessage } from "./chat.service.js";
import { chatMessageSchema } from "./chat.validation.js";

export const chatRouter = Router();

const matchIdSchema = z.string().trim().min(1).max(100);

chatRouter.post("/:id/chat", requireAuth, async (req, res, next) => {
  try {
    const matchId = matchIdSchema.parse(req.params.id);
    const input = chatMessageSchema.parse(req.body);
    const message = await postChatMessage(
      matchId,
      req.auth!.userId,
      input.text,
    );
    res.status(201).json({ message });
  } catch (error) {
    next(error);
  }
});
