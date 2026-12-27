import { Router } from "express";
import { z } from "zod";
import { requireAuth } from "../../middleware/require-auth.js";
import { requireRole } from "../../middleware/require-role.js";
import { REACTION_EMOJIS } from "../../models/match-reaction.model.js";
import {
  addMatchReaction,
  getMatchAnalytics,
  getMatchReactions,
  getMatchViewers,
} from "./match-analytics.service.js";
import {
  getBallsSince,
  getMatchById,
  listMatches,
  updateSimulatorAction,
} from "./match.service.js";

export const matchRouter = Router();

const matchIdSchema = z.string().trim().min(1).max(100);
const ballsQuerySchema = z.object({
  since: z.coerce.number().int().min(0).default(0),
  limit: z.coerce.number().int().min(1).max(5000).optional(),
});
const simulateSchema = z.object({
  action: z.enum(["start", "pause", "resume"]),
});
const reactionSchema = z.object({
  emoji: z.enum(REACTION_EMOJIS),
});

matchRouter.get("/", async (_req, res, next) => {
  try {
    const matches = await listMatches();
    res.status(200).json({ matches });
  } catch (error) {
    next(error);
  }
});

matchRouter.get("/:id/balls", async (req, res, next) => {
  try {
    const matchId = matchIdSchema.parse(req.params.id);
    const query = ballsQuerySchema.parse(req.query);
    const result = await getBallsSince(matchId, query.since, query.limit);
    res.status(200).json(result);
  } catch (error) {
    next(error);
  }
});

matchRouter.get("/:id/analytics", async (req, res, next) => {
  try {
    const matchId = matchIdSchema.parse(req.params.id);
    const analytics = await getMatchAnalytics(matchId);
    res.status(200).json({ analytics });
  } catch (error) {
    next(error);
  }
});

matchRouter.get("/:id/reactions", async (req, res, next) => {
  try {
    const matchId = matchIdSchema.parse(req.params.id);
    const reactions = await getMatchReactions(matchId);
    res.status(200).json(reactions);
  } catch (error) {
    next(error);
  }
});

matchRouter.post("/:id/reactions", async (req, res, next) => {
  try {
    const matchId = matchIdSchema.parse(req.params.id);
    const input = reactionSchema.parse(req.body);
    const actorKey = req.auth?.userId ?? req.ip ?? "anonymous";
    const result = await addMatchReaction(matchId, input.emoji, actorKey);
    res.status(201).json(result);
  } catch (error) {
    next(error);
  }
});

matchRouter.get("/:id/viewers", async (req, res, next) => {
  try {
    const matchId = matchIdSchema.parse(req.params.id);
    const result = await getMatchViewers(matchId);
    res.status(200).json(result);
  } catch (error) {
    next(error);
  }
});

matchRouter.get("/:id", async (req, res, next) => {
  try {
    const matchId = matchIdSchema.parse(req.params.id);
    const match = await getMatchById(matchId);
    res.status(200).json({ match });
  } catch (error) {
    next(error);
  }
});

matchRouter.post(
  "/:id/simulate",
  requireAuth,
  requireRole("admin"),
  async (req, res, next) => {
    try {
      const matchId = matchIdSchema.parse(req.params.id);
      const input = simulateSchema.parse(req.body);
      const match = await updateSimulatorAction(matchId, input.action);
      res.status(200).json({ match });
    } catch (error) {
      next(error);
    }
  },
);
