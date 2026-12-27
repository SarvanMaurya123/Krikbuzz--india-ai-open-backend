import { Router } from "express";
import { z } from "zod";
import { getLeaderboard } from "./leaderboard.service.js";

export const leaderboardRouter = Router();

const matchIdSchema = z.string().trim().min(1).max(100);

leaderboardRouter.get("/:id/leaderboard", async (req, res, next) => {
  try {
    const matchId = matchIdSchema.parse(req.params.id);
    const leaderboard = await getLeaderboard(matchId);
    res.status(200).json({ leaderboard });
  } catch (error) {
    next(error);
  }
});
