import { Router } from "express";
import { z } from "zod";
import { requireAuth } from "../../middleware/require-auth.js";
import { listChatMessages, postChatMessage } from "./chat.service.js";
import { chatMessageSchema } from "./chat.validation.js";

export const chatRouter = Router();

const matchIdSchema = z.string().trim().min(1).max(100);
const chatListQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(200).default(50),
});

chatRouter.get("/:id/chat", async (req, res, next) => {
  try {
    const matchId = matchIdSchema.parse(req.params.id);
    const query = chatListQuerySchema.parse(req.query);
    const messages = await listChatMessages(matchId, query.limit);
    res.status(200).json({ messages });
  } catch (error) {
    next(error);
  }
});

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
