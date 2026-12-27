import mongoose, { Schema } from "mongoose";

export type CommentaryStatus = "completed" | "failed";

export interface Commentary {
  matchId: string;
  seq: number;
  text: string;
  provider: string;
  status: CommentaryStatus;
  createdAt: Date;
}

export type CommentaryDocument = mongoose.HydratedDocument<Commentary>;

const commentarySchema = new Schema<Commentary>(
  {
    matchId: { type: String, required: true },
    seq: { type: Number, required: true, min: 1 },
    text: { type: String, required: true, default: "" },
    provider: { type: String, required: true },
    status: {
      type: String,
      enum: ["completed", "failed"],
      required: true,
    },
    createdAt: { type: Date, required: true, default: Date.now },
  },
  { versionKey: false },
);

commentarySchema.index({ matchId: 1, seq: 1 }, { unique: true });

export const CommentaryModel = mongoose.model<Commentary>(
  "Commentary",
  commentarySchema,
);
