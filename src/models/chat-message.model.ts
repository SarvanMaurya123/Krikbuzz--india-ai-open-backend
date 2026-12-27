import mongoose, { Schema, type HydratedDocument } from "mongoose";

export interface ChatMessage {
  matchId: string;
  userId: mongoose.Types.ObjectId;
  text: string;
  moderation: {
    status: "approved" | "blocked";
    provider?: string;
    reasonCode?: string;
  };
  createdAt: Date;
  updatedAt: Date;
}

export type ChatMessageDocument = HydratedDocument<ChatMessage>;

const moderationSchema = new Schema(
  {
    status: { type: String, enum: ["approved", "blocked"], required: true },
    provider: { type: String, default: null },
    reasonCode: { type: String, default: null },
  },
  { _id: false },
);

const chatMessageSchema = new Schema<ChatMessage>(
  {
    matchId: { type: String, required: true },
    userId: { type: Schema.Types.ObjectId, required: true, ref: "User" },
    text: { type: String, required: true, trim: true, maxlength: 500 },
    moderation: { type: moderationSchema, required: true },
  },
  { timestamps: true, versionKey: false },
);

chatMessageSchema.index({ matchId: 1, createdAt: -1 });

export const ChatMessageModel = mongoose.model<ChatMessage>(
  "ChatMessage",
  chatMessageSchema,
);
