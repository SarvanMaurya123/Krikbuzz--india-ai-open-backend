import mongoose, { Schema } from "mongoose";

export type ExtraType = "wide" | "no_ball" | "bye" | "leg_bye" | "penalty";

export interface Ball {
  matchId: string;
  seq: number;
  innings: number;
  overIndex: number;
  deliveryInOver: number;
  batterId: string;
  nonStrikerId: string;
  bowlerId: string;
  batterRuns: number;
  extras: number;
  totalRuns: number;
  extraType?: ExtraType | null;
  isLegalDelivery: boolean;
  isWicket: boolean;
  wicketType?: string | null;
  dismissedPlayerId?: string | null;
  generation: number;
  timestamp: Date;
}

const ballSchema = new Schema<Ball>(
  {
    matchId: { type: String, required: true },
    seq: { type: Number, required: true, min: 1 },
    innings: { type: Number, required: true, min: 1 },
    overIndex: { type: Number, required: true, min: 0 },
    deliveryInOver: { type: Number, required: true, min: 1 },
    batterId: { type: String, required: true },
    nonStrikerId: { type: String, required: true },
    bowlerId: { type: String, required: true },
    batterRuns: { type: Number, required: true, min: 0 },
    extras: { type: Number, required: true, min: 0 },
    totalRuns: { type: Number, required: true, min: 0 },
    extraType: {
      type: String,
      enum: ["wide", "no_ball", "bye", "leg_bye", "penalty", null],
      default: null,
    },
    isLegalDelivery: { type: Boolean, required: true },
    isWicket: { type: Boolean, required: true, default: false },
    wicketType: { type: String, default: null },
    dismissedPlayerId: { type: String, default: null },
    generation: { type: Number, required: true, min: 1 },
    timestamp: { type: Date, required: true, default: Date.now },
  },
  { versionKey: false },
);

ballSchema.index({ matchId: 1, seq: 1 }, { unique: true });
ballSchema.index({ matchId: 1, innings: 1, overIndex: 1, seq: 1 });
ballSchema.index({ matchId: 1, batterId: 1 });
ballSchema.index({ matchId: 1, bowlerId: 1 });

export const BallModel = mongoose.model<Ball>("Ball", ballSchema);
