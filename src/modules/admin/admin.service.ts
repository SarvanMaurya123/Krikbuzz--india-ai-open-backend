import { randomUUID } from "node:crypto";
import { logger } from "../../config/logger.js";
import {
  ADMIN_MUTATION_LOCK_ID,
  AdminOperationLockModel,
} from "../../models/admin-operation-lock.model.js";
import { AdminAuditLogModel } from "../../models/admin-audit-log.model.js";
import { ChatMessageModel } from "../../models/chat-message.model.js";
import { CommentaryJobModel } from "../../models/commentary-job.model.js";
import { MatchReactionModel } from "../../models/match-reaction.model.js";
import { MatchModel } from "../../models/match.model.js";
import { RefreshTokenModel } from "../../models/refresh-token.model.js";
import { UserModel } from "../../models/user.model.js";
import { matchStream } from "../../realtime/match-stream.js";
import { AppError } from "../../shared/errors/app-error.js";
import { isDuplicateKeyError } from "../../shared/errors/mongo-errors.js";

const LOCK_TTL_MS = 15_000;

export type AdminRole = "fan" | "admin";
export type UserStatus = "active" | "disabled";

export interface AdminActor {
  actorType: "user" | "cli";
  actorId?: string;
  requestId?: string;
  ip?: string;
}

export interface AdminUserView {
  id: string;
  name: string;
  email: string;
  role: AdminRole;
  status: UserStatus;
  createdAt?: string;
  updatedAt?: string;
}

interface UserRecord {
  _id: unknown;
  name: string;
  email: string;
  role: AdminRole;
  status: UserStatus;
  createdAt?: Date | string;
  updatedAt?: Date | string;
}

export interface ListUsersInput {
  page: number;
  limit: number;
  search?: string;
  role?: AdminRole;
  status?: UserStatus;
}

function toIso(value: Date | string | undefined): string | undefined {
  if (!value) return undefined;
  const date = value instanceof Date ? value : new Date(value);
  return Number.isNaN(date.getTime()) ? undefined : date.toISOString();
}

function toAdminUser(user: UserRecord): AdminUserView {
  const view: AdminUserView = {
    id: String(user._id),
    name: user.name,
    email: user.email,
    role: user.role,
    status: user.status,
  };
  const createdAt = toIso(user.createdAt);
  const updatedAt = toIso(user.updatedAt);
  if (createdAt) view.createdAt = createdAt;
  if (updatedAt) view.updatedAt = updatedAt;
  return view;
}

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

async function acquireAdminMutationLock(): Promise<string> {
  const owner = randomUUID();
  const now = new Date();
  try {
    await AdminOperationLockModel.findOneAndUpdate(
      {
        _id: ADMIN_MUTATION_LOCK_ID,
        $or: [{ expiresAt: { $lte: now } }, { expiresAt: { $exists: false } }],
      },
      { $set: { owner, expiresAt: new Date(now.getTime() + LOCK_TTL_MS) } },
      { upsert: true, new: true },
    );
    return owner;
  } catch (error) {
    if (isDuplicateKeyError(error)) {
      throw new AppError(
        409,
        "ADMIN_OPERATION_IN_PROGRESS",
        "Another admin operation is in progress. Try again",
        { "Retry-After": "1" },
      );
    }
    throw error;
  }
}

async function releaseAdminMutationLock(owner: string): Promise<void> {
  try {
    await AdminOperationLockModel.deleteOne({
      _id: ADMIN_MUTATION_LOCK_ID,
      owner,
    });
  } catch (error) {
    logger.warn({ err: error }, "Failed to release admin mutation lock");
  }
}

async function recordAudit(
  actor: AdminActor,
  action: "user.role.update" | "user.status.update" | "user.sessions.revoke",
  targetUserId: unknown,
  details: Record<string, unknown>,
): Promise<void> {
  await AdminAuditLogModel.create({
    actorId: actor.actorId ?? null,
    actorType: actor.actorType,
    action,
    targetUserId,
    details,
    requestId: actor.requestId ?? null,
    ip: actor.ip ?? null,
  });
}

async function withAdminLock<T>(work: () => Promise<T>): Promise<T> {
  const owner = await acquireAdminMutationLock();
  try {
    return await work();
  } finally {
    await releaseAdminMutationLock(owner);
  }
}

export async function listUsers(
  input: ListUsersInput,
): Promise<{
  users: AdminUserView[];
  pagination: {
    page: number;
    limit: number;
    total: number;
    totalPages: number;
  };
}> {
  const filter: Record<string, unknown> = {};
  if (input.role) filter.role = input.role;
  if (input.status) filter.status = input.status;
  if (input.search) {
    const pattern = escapeRegex(input.search);
    filter.$or = [
      { name: { $regex: pattern, $options: "i" } },
      { email: { $regex: pattern, $options: "i" } },
    ];
  }

  const skip = (input.page - 1) * input.limit;
  const [users, total] = await Promise.all([
    UserModel.find(filter)
      .sort({ createdAt: -1, _id: 1 })
      .skip(skip)
      .limit(input.limit)
      .select("name email role status createdAt updatedAt")
      .lean(),
    UserModel.countDocuments(filter),
  ]);

  return {
    users: (users as unknown as UserRecord[]).map(toAdminUser),
    pagination: {
      page: input.page,
      limit: input.limit,
      total,
      totalPages: Math.ceil(total / input.limit),
    },
  };
}

export async function updateUserRole(
  targetUserId: string,
  role: AdminRole,
  actor: AdminActor,
): Promise<AdminUserView> {
  return withAdminLock(async () => {
    const target = (await UserModel.findById(targetUserId)) as
      | (UserRecord & { _id: unknown })
      | null;
    if (!target) {
      throw new AppError(404, "USER_NOT_FOUND", "User not found");
    }
    if (target.role === role) {
      return toAdminUser(target);
    }
    if (actor.actorType === "user" && actor.actorId === String(target._id)) {
      throw new AppError(
        409,
        "SELF_ROLE_CHANGE_FORBIDDEN",
        "Admins cannot change their own role through this endpoint",
      );
    }
    if (
      target.role === "admin" &&
      target.status === "active" &&
      role === "fan"
    ) {
      const otherActiveAdmins = await UserModel.countDocuments({
        _id: { $ne: target._id },
        role: "admin",
        status: "active",
      });
      if (otherActiveAdmins === 0) {
        throw new AppError(
          409,
          "LAST_ADMIN_PROTECTION",
          "At least one active admin must remain",
        );
      }
    }

    const updated = (await UserModel.findByIdAndUpdate(
      target._id,
      { $set: { role } },
      { new: true, runValidators: true },
    )) as UserRecord | null;
    if (!updated) {
      throw new AppError(404, "USER_NOT_FOUND", "User not found");
    }

    await RefreshTokenModel.deleteMany({ userId: target._id });
    await recordAudit(actor, "user.role.update", target._id, {
      from: target.role,
      to: role,
    });
    return toAdminUser(updated);
  });
}

export async function updateUserStatus(
  targetUserId: string,
  status: UserStatus,
  actor: AdminActor,
): Promise<AdminUserView> {
  return withAdminLock(async () => {
    const target = (await UserModel.findById(targetUserId)) as
      | UserRecord
      | null;
    if (!target) {
      throw new AppError(404, "USER_NOT_FOUND", "User not found");
    }
    if (target.status === status) {
      return toAdminUser(target);
    }
    if (actor.actorType === "user" && actor.actorId === String(target._id)) {
      throw new AppError(
        409,
        "SELF_STATUS_CHANGE_FORBIDDEN",
        "Admins cannot change their own status through this endpoint",
      );
    }
    if (
      target.role === "admin" &&
      target.status === "active" &&
      status === "disabled"
    ) {
      const otherActiveAdmins = await UserModel.countDocuments({
        _id: { $ne: target._id },
        role: "admin",
        status: "active",
      });
      if (otherActiveAdmins === 0) {
        throw new AppError(
          409,
          "LAST_ADMIN_PROTECTION",
          "At least one active admin must remain",
        );
      }
    }

    const updated = (await UserModel.findByIdAndUpdate(
      target._id,
      { $set: { status } },
      { new: true, runValidators: true },
    )) as UserRecord | null;
    if (!updated) {
      throw new AppError(404, "USER_NOT_FOUND", "User not found");
    }

    if (status === "disabled") {
      await RefreshTokenModel.deleteMany({ userId: target._id });
    }
    await recordAudit(actor, "user.status.update", target._id, {
      from: target.status,
      to: status,
    });
    return toAdminUser(updated);
  });
}

export async function revokeUserSessions(
  targetUserId: string,
  actor: AdminActor,
): Promise<{ revokedSessions: number }> {
  const target = await UserModel.findById(targetUserId).select("_id");
  if (!target) {
    throw new AppError(404, "USER_NOT_FOUND", "User not found");
  }
  const result = await RefreshTokenModel.deleteMany({ userId: target._id });
  const revokedSessions = result.deletedCount ?? 0;
  await recordAudit(actor, "user.sessions.revoke", target._id, {
    revokedSessions,
  });
  return { revokedSessions };
}

export async function listAuditLogs(limit: number): Promise<
  Array<{
    id: string;
    actorId: string | null;
    actorType: string;
    action: string;
    targetUserId: string;
    details: Record<string, unknown>;
    requestId: string | null;
    ip: string | null;
    createdAt: string | undefined;
  }>
> {
  const logs = await AdminAuditLogModel.find()
    .sort({ createdAt: -1, _id: -1 })
    .limit(limit)
    .lean();

  return (logs as Array<Record<string, unknown>>).map((log) => ({
    id: String(log._id),
    actorId: log.actorId ? String(log.actorId) : null,
    actorType: String(log.actorType ?? ""),
    action: String(log.action ?? ""),
    targetUserId: String(log.targetUserId ?? ""),
    details:
      typeof log.details === "object" && log.details !== null
        ? (log.details as Record<string, unknown>)
        : {},
    requestId: typeof log.requestId === "string" ? log.requestId : null,
    ip: typeof log.ip === "string" ? log.ip : null,
    createdAt: toIso(log.createdAt as Date | string | undefined),
  }));
}

export async function getAdminOverview() {
  const [
    totalUsers,
    activeUsers,
    disabledUsers,
    adminCount,
    totalMatches,
    liveMatches,
    runningSimulators,
    completedCommentary,
    failedCommentary,
    queuedCommentary,
    chatMessages,
    reactionTotals,
  ] = await Promise.all([
    UserModel.countDocuments(),
    UserModel.countDocuments({ status: "active" }),
    UserModel.countDocuments({ status: "disabled" }),
    UserModel.countDocuments({ role: "admin" }),
    MatchModel.countDocuments(),
    MatchModel.countDocuments({ status: "live" }),
    MatchModel.countDocuments({ "simulator.enabled": true }),
    CommentaryJobModel.countDocuments({ status: "completed" }),
    CommentaryJobModel.countDocuments({ status: "failed" }),
    CommentaryJobModel.countDocuments({ status: "queued" }),
    ChatMessageModel.countDocuments({ "moderation.status": "approved" }),
    MatchReactionModel.aggregate<{ total: number }>([
      { $group: { _id: null, total: { $sum: "$total" } } },
    ]),
  ]);

  return {
    users: {
      total: totalUsers,
      active: activeUsers,
      disabled: disabledUsers,
      admins: adminCount,
      fans: Math.max(0, totalUsers - adminCount),
    },
    matches: {
      total: totalMatches,
      live: liveMatches,
      runningSimulators,
    },
    commentary: {
      completed: completedCommentary,
      failed: failedCommentary,
      queued: queuedCommentary,
    },
    chatMessages,
    reactions: reactionTotals[0]?.total ?? 0,
    activeViewers: matchStream.totalSubscriberCount(),
  };
}

export async function setUserRoleByEmail(
  email: string,
  role: AdminRole,
): Promise<AdminUserView> {
  const user = (await UserModel.findOne({ email }).select("_id")) as
    | { _id: unknown }
    | null;
  if (!user) {
    throw new AppError(404, "USER_NOT_FOUND", `No user exists for ${email}`);
  }
  return updateUserRole(String(user._id), role, { actorType: "cli" });
}
