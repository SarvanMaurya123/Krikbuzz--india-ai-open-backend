import mongoose, { Schema, type HydratedDocument } from "mongoose";

export type CommentaryJobStatus = "queued" | "processing" | "completed" | "failed";

export interface CommentaryJob {
  matchId: string;
  seq: number;
  status: CommentaryJobStatus;
  attempts: number;
  maxAttempts: number;
  nextAttemptAt: Date;
  lockedBy?: string | null;
  lockedUntil?: Date | null;
  lastErrorCode?: string | null;
  createdAt: Date;
  updatedAt: Date;
}

export type CommentaryJobDocument = HydratedDocument<CommentaryJob>;

const commentaryJobSchema = new Schema<CommentaryJob>(
  {
    matchId: { type: String, required: true },
    seq: { type: Number, required: true, min: 1 },
    status: {
      type: String,
      enum: ["queued", "processing", "completed", "failed"],
      required: true,
      default: "queued",
    },
    attempts: { type: Number, required: true, min: 0, default: 0 },
    maxAttempts: { type: Number, required: true, min: 1, default: 3 },
    nextAttemptAt: { type: Date, required: true, default: Date.now },
    lockedBy: { type: String, default: null },
    lockedUntil: { type: Date, default: null },
    lastErrorCode: { type: String, default: null },
  },
  { timestamps: true, versionKey: false },
);

commentaryJobSchema.index({ matchId: 1, seq: 1 }, { unique: true });
commentaryJobSchema.index({ status: 1, nextAttemptAt: 1 });
commentaryJobSchema.index({ status: 1, lockedUntil: 1 });

export const CommentaryJobModel = mongoose.model<CommentaryJob>(
  "CommentaryJob",
  commentaryJobSchema,
);
