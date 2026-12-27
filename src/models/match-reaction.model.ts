import mongoose, { Schema, type HydratedDocument } from "mongoose";

export const REACTION_EMOJIS = ["🔥", "👏", "🏏", "😱", "💯", "🎉"] as const;
export type ReactionEmoji = (typeof REACTION_EMOJIS)[number];

export interface MatchReaction {
  matchId: string;
  counts: {
    "🔥": number;
    "👏": number;
    "🏏": number;
    "😱": number;
    "💯": number;
    "🎉": number;
  };
  total: number;
  updatedAt: Date;
}

export type MatchReactionDocument = HydratedDocument<MatchReaction>;

const matchReactionSchema = new Schema<MatchReaction>(
  {
    matchId: { type: String, required: true, unique: true },
    counts: {
      "🔥": { type: Number, default: 0, min: 0 },
      "👏": { type: Number, default: 0, min: 0 },
      "🏏": { type: Number, default: 0, min: 0 },
      "😱": { type: Number, default: 0, min: 0 },
      "💯": { type: Number, default: 0, min: 0 },
      "🎉": { type: Number, default: 0, min: 0 },
    },
    total: { type: Number, default: 0, min: 0 },
  },
  { timestamps: true, versionKey: false },
);

export const MatchReactionModel = mongoose.model<MatchReaction>(
  "MatchReaction",
  matchReactionSchema,
);
