import { Router } from "express";
import { z } from "zod";
import { reprocessFailedCommentary } from "../../jobs/commentary.worker.js";
import { requireAuth } from "../../middleware/require-auth.js";
import { requireRole } from "../../middleware/require-role.js";

export const commentaryRouter = Router();

const matchIdSchema = z.string().trim().min(1).max(100);
const seqSchema = z.coerce.number().int().min(1);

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
