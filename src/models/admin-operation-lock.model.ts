import mongoose, { Schema } from "mongoose";

export const ADMIN_MUTATION_LOCK_ID = "admin-role-status-mutation";

export interface AdminOperationLock {
  _id: string;
  owner: string;
  expiresAt: Date;
}

const adminOperationLockSchema = new Schema<AdminOperationLock>(
  {
    _id: { type: String, required: true },
    owner: { type: String, required: true },
    expiresAt: { type: Date, required: true },
  },
  { versionKey: false },
);

adminOperationLockSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });

export const AdminOperationLockModel = mongoose.model<AdminOperationLock>(
  "AdminOperationLock",
  adminOperationLockSchema,
);
