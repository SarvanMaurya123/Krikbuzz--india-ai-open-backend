import mongoose, { Schema, type InferSchemaType } from "mongoose";

const adminAuditLogSchema = new Schema(
  {
    actorId: { type: Schema.Types.ObjectId, ref: "User", default: null },
    actorType: { type: String, enum: ["user", "cli"], required: true },
    action: {
      type: String,
      enum: [
        "user.role.update",
        "user.status.update",
        "user.sessions.revoke",
      ],
      required: true,
    },
    targetUserId: { type: Schema.Types.ObjectId, ref: "User", required: true },
    details: { type: Schema.Types.Mixed, default: {} },
    requestId: { type: String, default: null },
    ip: { type: String, default: null },
  },
  { timestamps: { createdAt: true, updatedAt: false }, versionKey: false },
);

adminAuditLogSchema.index({ targetUserId: 1, createdAt: -1 });
adminAuditLogSchema.index({ actorId: 1, createdAt: -1 });
adminAuditLogSchema.index({ createdAt: -1, _id: -1 });

export type AdminAuditLog = InferSchemaType<typeof adminAuditLogSchema>;
export const AdminAuditLogModel = mongoose.model(
  "AdminAuditLog",
  adminAuditLogSchema,
);
