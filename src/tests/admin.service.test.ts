import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../models/admin-operation-lock.model.js", () => ({
  ADMIN_MUTATION_LOCK_ID: "admin-role-status-mutation",
  AdminOperationLockModel: {
    findOneAndUpdate: vi.fn(),
    deleteOne: vi.fn(),
  },
}));

vi.mock("../models/admin-audit-log.model.js", () => ({
  AdminAuditLogModel: {
    create: vi.fn(),
    find: vi.fn(),
  },
}));

vi.mock("../models/refresh-token.model.js", () => ({
  RefreshTokenModel: {
    deleteMany: vi.fn(),
  },
}));

vi.mock("../models/user.model.js", () => ({
  UserModel: {
    find: vi.fn(),
    findOne: vi.fn(),
    findById: vi.fn(),
    findByIdAndUpdate: vi.fn(),
    countDocuments: vi.fn(),
  },
}));

import { AdminAuditLogModel } from "../models/admin-audit-log.model.js";
import { AdminOperationLockModel } from "../models/admin-operation-lock.model.js";
import { RefreshTokenModel } from "../models/refresh-token.model.js";
import { UserModel } from "../models/user.model.js";
import {
  revokeUserSessions,
  setUserRoleByEmail,
  updateUserRole,
  updateUserStatus,
  listUsers,
} from "../modules/admin/admin.service.js";

const targetId = "507f1f77bcf86cd799439011";
const actorId = "507f1f77bcf86cd799439012";
const actor = { actorType: "user" as const, actorId };

const userModel = UserModel as unknown as Record<string, ReturnType<typeof vi.fn>>;
const lockModel = AdminOperationLockModel as unknown as Record<
  string,
  ReturnType<typeof vi.fn>
>;
const refreshModel = RefreshTokenModel as unknown as Record<
  string,
  ReturnType<typeof vi.fn>
>;
const auditModel = AdminAuditLogModel as unknown as Record<
  string,
  ReturnType<typeof vi.fn>
>;

function target(overrides: Record<string, unknown> = {}) {
  return {
    _id: targetId,
    name: "Cricket Fan",
    email: "fan@example.com",
    role: "fan",
    status: "active",
    createdAt: new Date("2026-01-01T00:00:00.000Z"),
    ...overrides,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  lockModel.findOneAndUpdate!.mockResolvedValue({});
  lockModel.deleteOne!.mockResolvedValue({});
  userModel.countDocuments!.mockResolvedValue(1);
  refreshModel.deleteMany!.mockResolvedValue({ deletedCount: 2 });
  auditModel.create!.mockResolvedValue({});
});

describe("updateUserRole", () => {
  it("promotes a fan, revokes refresh sessions, and writes an audit record", async () => {
    const existing = target();
    userModel.findById!.mockResolvedValue(existing);
    userModel.findByIdAndUpdate!.mockResolvedValue({ ...existing, role: "admin" });

    const result = await updateUserRole(targetId, "admin", actor);

    expect(result.role).toBe("admin");
    expect(userModel.findByIdAndUpdate).toHaveBeenCalledWith(
      targetId,
      { $set: { role: "admin" } },
      { new: true, runValidators: true },
    );
    expect(refreshModel.deleteMany).toHaveBeenCalledWith({ userId: targetId });
    expect(auditModel.create).toHaveBeenCalledWith(
      expect.objectContaining({
        actorId,
        actorType: "user",
        action: "user.role.update",
        targetUserId: targetId,
        details: { from: "fan", to: "admin" },
      }),
    );
    expect(lockModel.deleteOne).toHaveBeenCalled();
  });

  it("is idempotent without audit/session side effects when role is unchanged", async () => {
    userModel.findById!.mockResolvedValue(target({ role: "admin" }));

    const result = await updateUserRole(targetId, "admin", actor);

    expect(result.role).toBe("admin");
    expect(userModel.findByIdAndUpdate).not.toHaveBeenCalled();
    expect(refreshModel.deleteMany).not.toHaveBeenCalled();
    expect(auditModel.create).not.toHaveBeenCalled();
  });

  it("blocks self role changes", async () => {
    userModel.findById!.mockResolvedValue(target({ _id: actorId }));

    await expect(updateUserRole(actorId, "admin", actor)).rejects.toMatchObject({
      statusCode: 409,
      code: "SELF_ROLE_CHANGE_FORBIDDEN",
    });
    expect(userModel.findByIdAndUpdate).not.toHaveBeenCalled();
  });

  it("protects the last active admin from demotion", async () => {
    userModel.findById!.mockResolvedValue(target({ role: "admin" }));
    userModel.countDocuments!.mockResolvedValue(0);

    await expect(updateUserRole(targetId, "fan", actor)).rejects.toMatchObject({
      statusCode: 409,
      code: "LAST_ADMIN_PROTECTION",
    });
    expect(userModel.findByIdAndUpdate).not.toHaveBeenCalled();
    expect(auditModel.create).not.toHaveBeenCalled();
  });

  it("allows demotion when another active admin exists", async () => {
    const existing = target({ role: "admin" });
    userModel.findById!.mockResolvedValue(existing);
    userModel.countDocuments!.mockResolvedValue(1);
    userModel.findByIdAndUpdate!.mockResolvedValue({ ...existing, role: "fan" });

    const result = await updateUserRole(targetId, "fan", actor);

    expect(result.role).toBe("fan");
    expect(userModel.countDocuments).toHaveBeenCalledWith({
      _id: { $ne: targetId },
      role: "admin",
      status: "active",
    });
  });

  it("returns 404 for a missing target", async () => {
    userModel.findById!.mockResolvedValue(null);

    await expect(updateUserRole(targetId, "admin", actor)).rejects.toMatchObject({
      statusCode: 404,
      code: "USER_NOT_FOUND",
    });
  });

  it("maps a held mutation lock to a retryable conflict", async () => {
    lockModel.findOneAndUpdate!.mockRejectedValue({ code: 11000 });

    await expect(updateUserRole(targetId, "admin", actor)).rejects.toMatchObject({
      statusCode: 409,
      code: "ADMIN_OPERATION_IN_PROGRESS",
    });
    expect(userModel.findById).not.toHaveBeenCalled();
  });

  it("always releases the lock when domain validation fails", async () => {
    userModel.findById!.mockResolvedValue(target({ role: "admin" }));
    userModel.countDocuments!.mockResolvedValue(0);

    await expect(updateUserRole(targetId, "fan", actor)).rejects.toThrow();
    expect(lockModel.deleteOne).toHaveBeenCalledWith({
      _id: "admin-role-status-mutation",
      owner: expect.any(String),
    });
  });
});

describe("updateUserStatus", () => {
  it("disables a user and revokes refresh sessions", async () => {
    const existing = target();
    userModel.findById!.mockResolvedValue(existing);
    userModel.findByIdAndUpdate!.mockResolvedValue({ ...existing, status: "disabled" });

    const result = await updateUserStatus(targetId, "disabled", actor);

    expect(result.status).toBe("disabled");
    expect(refreshModel.deleteMany).toHaveBeenCalledWith({ userId: targetId });
    expect(auditModel.create).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "user.status.update",
        details: { from: "active", to: "disabled" },
      }),
    );
  });

  it("blocks self status changes", async () => {
    userModel.findById!.mockResolvedValue(target({ _id: actorId }));

    await expect(
      updateUserStatus(actorId, "disabled", actor),
    ).rejects.toMatchObject({
      statusCode: 409,
      code: "SELF_STATUS_CHANGE_FORBIDDEN",
    });
  });

  it("protects the last active admin from being disabled", async () => {
    userModel.findById!.mockResolvedValue(target({ role: "admin" }));
    userModel.countDocuments!.mockResolvedValue(0);

    await expect(
      updateUserStatus(targetId, "disabled", actor),
    ).rejects.toMatchObject({
      statusCode: 409,
      code: "LAST_ADMIN_PROTECTION",
    });
    expect(userModel.findByIdAndUpdate).not.toHaveBeenCalled();
  });
});

describe("revokeUserSessions and CLI helpers", () => {
  it("revokes target sessions and audits the count", async () => {
    userModel.findById!.mockReturnValue({
      select: vi.fn().mockResolvedValue({ _id: targetId }),
    });
    refreshModel.deleteMany!.mockResolvedValue({ deletedCount: 4 });

    const result = await revokeUserSessions(targetId, actor);

    expect(result).toEqual({ revokedSessions: 4 });
    expect(auditModel.create).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "user.sessions.revoke",
        details: { revokedSessions: 4 },
      }),
    );
  });

  it("resolves CLI role changes by email and records a CLI actor", async () => {
    userModel.findOne!.mockReturnValue({
      select: vi.fn().mockResolvedValue({ _id: targetId }),
    });
    const existing = target();
    userModel.findById!.mockResolvedValue(existing);
    userModel.findByIdAndUpdate!.mockResolvedValue({ ...existing, role: "admin" });

    const result = await setUserRoleByEmail("fan@example.com", "admin");

    expect(result.role).toBe("admin");
    expect(auditModel.create).toHaveBeenCalledWith(
      expect.objectContaining({ actorType: "cli", actorId: null }),
    );
  });

  it("throws for an unknown CLI email", async () => {
    userModel.findOne!.mockReturnValue({
      select: vi.fn().mockResolvedValue(null),
    });

    await expect(
      setUserRoleByEmail("missing@example.com", "admin"),
    ).rejects.toMatchObject({ statusCode: 404, code: "USER_NOT_FOUND" });
  });
});

describe("listUsers", () => {
  it("escapes search text and returns paginated safe user fields", async () => {
    const lean = vi.fn().mockResolvedValue([
      {
        _id: targetId,
        name: "Fan",
        email: "fan@example.com",
        role: "fan",
        status: "active",
        createdAt: new Date("2026-01-01T00:00:00.000Z"),
        passwordHash: "must-not-leak",
      },
    ]);
    const select = vi.fn().mockReturnValue({ lean });
    const limit = vi.fn().mockReturnValue({ select });
    const skip = vi.fn().mockReturnValue({ limit });
    const sort = vi.fn().mockReturnValue({ skip });
    userModel.find!.mockReturnValue({ sort });
    userModel.countDocuments!.mockResolvedValue(21);

    const result = await listUsers({
      page: 2,
      limit: 10,
      search: "a+b.*",
      role: "fan",
      status: "active",
    });

    expect(userModel.find).toHaveBeenCalledWith({
      role: "fan",
      status: "active",
      $or: [
        { name: { $regex: "a\\+b\\.\\*", $options: "i" } },
        { email: { $regex: "a\\+b\\.\\*", $options: "i" } },
      ],
    });
    expect(skip).toHaveBeenCalledWith(10);
    expect(limit).toHaveBeenCalledWith(10);
    expect(result.pagination).toEqual({
      page: 2,
      limit: 10,
      total: 21,
      totalPages: 3,
    });
    expect(result.users[0]).not.toHaveProperty("passwordHash");
  });
});
