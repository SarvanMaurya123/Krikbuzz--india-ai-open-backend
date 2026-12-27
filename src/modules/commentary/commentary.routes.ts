import { Router } from "express";
import { z } from "zod";
import { reprocessFailedCommentary } from "../../jobs/commentary.worker.js";
import { listInningsSummaries } from "../../jobs/innings-summary.worker.js";
import { requireAuth } from "../../middleware/require-auth.js";
import { requireRole } from "../../middleware/require-role.js";
import { CommentaryModel } from "../../models/commentary.model.js";
import { MatchModel } from "../../models/match.model.js";
import { AppError } from "../../shared/errors/app-error.js";

export const commentaryRouter = Router();

const matchIdSchema = z.string().trim().min(1).max(100);
const seqSchema = z.coerce.number().int().min(1);
const commentaryQuerySchema = z.object({
  since: z.coerce.number().int().min(0).default(0),
  limit: z.coerce.number().int().min(1).max(500).default(200),
});

commentaryRouter.get("/:id/commentary", async (req, res, next) => {
  try {
    const matchId = matchIdSchema.parse(req.params.id);
    const query = commentaryQuerySchema.parse(req.query);
    const exists = await MatchModel.exists({ _id: matchId });
    if (!exists) {
      throw new AppError(404, "MATCH_NOT_FOUND", "Match not found");
    }
    const items = await CommentaryModel.find({
      matchId,
      seq: { $gt: query.since },
    })
      .sort({ seq: -1 })
      .limit(query.limit)
      .lean();

    const commentary = [...items].reverse().map((item) => ({
      matchId: item.matchId,
      seq: item.seq,
      text: item.text,
      provider: item.provider,
      status: item.status,
      createdAt:
        item.createdAt instanceof Date
          ? item.createdAt.toISOString()
          : String(item.createdAt),
    }));
    res.status(200).json({ commentary });
  } catch (error) {
    next(error);
  }
});

commentaryRouter.get("/:id/innings-summaries", async (req, res, next) => {
  try {
    const matchId = matchIdSchema.parse(req.params.id);
    const summaries = await listInningsSummaries(matchId);
    if (summaries === null) {
      throw new AppError(404, "MATCH_NOT_FOUND", "Match not found");
    }
    res.status(200).json({ summaries });
  } catch (error) {
    next(error);
  }
});

commentaryRouter.post(
  "/:id/commentary/:seq/reprocess",
  requireAuth,
  requireRole("admin"),
  async (req, res, next) => {
    try {
      const matchId = matchIdSchema.parse(req.params.id);
      const seq = seqSchema.parse(req.params.seq);
      await reprocessFailedCommentary(matchId, seq);
      res.status(202).json({ status: "queued" });
    } catch (error) {
      next(error);
    }
  },
);
