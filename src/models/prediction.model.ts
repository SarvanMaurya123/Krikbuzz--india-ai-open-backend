import mongoose, { Schema, type HydratedDocument } from "mongoose";
import type { PredictionBucket } from "../modules/scoring/scoring.js";

export type PredictionStatus = "open" | "locked" | "scored";
export type PredictionPoints = 0 | 3 | 10;

export interface Prediction {
  matchId: string;
  userId: mongoose.Types.ObjectId;
  innings: number;
  overIndex: number;
  bucket: PredictionBucket;
  status: PredictionStatus;
  points?: PredictionPoints;
  actualRuns?: number;
  createdAt: Date;
  scoredAt?: Date;
}

export type PredictionDocument = HydratedDocument<Prediction>;

const predictionSchema = new Schema<Prediction>(
  {
    matchId: { type: String, required: true },
    userId: { type: Schema.Types.ObjectId, required: true, ref: "User" },
    innings: { type: Number, required: true, min: 1 },
    overIndex: { type: Number, required: true, min: 0 },
    bucket: { type: String, enum: ["0-5", "6-10", "11+"], required: true },
    status: {
      type: String,
      enum: ["open", "locked", "scored"],
      default: "open",
    },
    points: { type: Number, enum: [0, 3, 10], default: null },
    actualRuns: { type: Number, default: null },
    scoredAt: { type: Date, default: null },
  },
  { timestamps: true, versionKey: false },
);

predictionSchema.index(
  { matchId: 1, innings: 1, overIndex: 1, userId: 1 },
  { unique: true },
);
predictionSchema.index({ matchId: 1, userId: 1, points: -1 });
predictionSchema.index({ matchId: 1, innings: 1, overIndex: 1, status: 1 });

export const PredictionModel = mongoose.model<Prediction>(
  "Prediction",
  predictionSchema,
);
