import { Router } from "express";
import { z } from "zod";
import { requireAuth } from "../../middleware/require-auth.js";
import { requireRole } from "../../middleware/require-role.js";
import {
  getUserPredictions,
  submitPrediction,
} from "./prediction.service.js";
import { generatePredictionInsight } from "./prediction-insight.service.js";
import {
  createPredictionInsightSchema,
  createPredictionSchema,
} from "./prediction.validation.js";

export const predictionRouter = Router();

const matchIdSchema = z.string().trim().min(1).max(100);

predictionRouter.post("/:id/predictions/insight", async (req, res, next) => {
  try {
    const matchId = matchIdSchema.parse(req.params.id);
    const input = createPredictionInsightSchema.parse(req.body);
    const insight = await generatePredictionInsight(matchId, input);
    res.status(200).json({ insight });
  } catch (error) {
    next(error);
  }
});

predictionRouter.get(
  "/:id/predictions/me",
  requireAuth,
  async (req, res, next) => {
    try {
      const matchId = matchIdSchema.parse(req.params.id);
      const predictions = await getUserPredictions(matchId, req.auth!.userId);
      res.status(200).json({ predictions });
    } catch (error) {
      next(error);
    }
  },
);

predictionRouter.post(
  "/:id/predictions",
  requireAuth,
  requireRole("fan"),
  async (req, res, next) => {
    try {
      const matchId = matchIdSchema.parse(req.params.id);
      const input = createPredictionSchema.parse(req.body);
      const prediction = await submitPrediction(
        matchId,
        req.auth!.userId,
        input,
      );
      res.status(201).json({ prediction });
    } catch (error) {
      next(error);
    }
  },
);
