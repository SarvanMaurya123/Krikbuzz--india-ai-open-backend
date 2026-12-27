import mongoose, { Schema, type HydratedDocument } from "mongoose";

export interface RateLimitBucket {
  key: string;
  timestamps: Date[];
  expiresAt: Date;
}

export type RateLimitBucketDocument = HydratedDocument<RateLimitBucket>;

const rateLimitBucketSchema = new Schema<RateLimitBucket>(
  {
    key: { type: String, required: true },
    timestamps: { type: [Date], default: [] },
    expiresAt: { type: Date, required: true },
  },
  { versionKey: false, minimize: false },
);

rateLimitBucketSchema.index({ key: 1 }, { unique: true });
rateLimitBucketSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });

export const RateLimitBucketModel = mongoose.model<RateLimitBucket>(
  "RateLimitBucket",
  rateLimitBucketSchema,
);
