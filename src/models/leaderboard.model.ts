import mongoose, { Schema, type HydratedDocument } from "mongoose";

export interface UserMatchScore {
  matchId: string;
  userId: mongoose.Types.ObjectId;
  totalPoints: number;
  correctPredictions: number;
  adjacentPredictions: number;
  predictionCount: number;
  createdAt: Date;
  updatedAt: Date;
}

export type UserMatchScoreDocument = HydratedDocument<UserMatchScore>;

const userMatchScoreSchema = new Schema<UserMatchScore>(
  {
    matchId: { type: String, required: true },
    userId: { type: Schema.Types.ObjectId, required: true, ref: "User" },
    totalPoints: { type: Number, default: 0, min: 0 },
    correctPredictions: { type: Number, default: 0, min: 0 },
    adjacentPredictions: { type: Number, default: 0, min: 0 },
    predictionCount: { type: Number, default: 0, min: 0 },
  },
  { timestamps: true, versionKey: false },
);

userMatchScoreSchema.index({ matchId: 1, userId: 1 }, { unique: true });
userMatchScoreSchema.index({
  matchId: 1,
  totalPoints: -1,
  correctPredictions: -1,
  userId: 1,
});

export const UserMatchScoreModel = mongoose.model<UserMatchScore>(
  "UserMatchScore",
  userMatchScoreSchema,
);
