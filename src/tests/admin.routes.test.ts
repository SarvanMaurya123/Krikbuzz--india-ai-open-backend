import jwt from "jsonwebtoken";
import request from "supertest";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../models/user.model.js", () => ({
  UserModel: {
    findById: vi.fn(),
  },
}));

vi.mock("../modules/admin/admin.service.js", () => ({
  listUsers: vi.fn(),
  updateUserRole: vi.fn(),
  updateUserStatus: vi.fn(),
  revokeUserSessions: vi.fn(),
  listAuditLogs: vi.fn(),
}));

import { createApp } from "../app.js";
import { env } from "../config/env.js";
import { UserModel } from "../models/user.model.js";
import {
  listAuditLogs,
  listUsers,
  revokeUserSessions,
  updateUserRole,
  updateUserStatus,
} from "../modules/admin/admin.service.js";
import { AppError } from "../shared/errors/app-error.js";

const app = createApp();
const targetId = "507f1f77bcf86cd799439011";
const userModel = UserModel as unknown as {
  findById: ReturnType<typeof vi.fn>;
};
const listUsersMock = listUsers as unknown as ReturnType<typeof vi.fn>;
const updateRoleMock = updateUserRole as unknown as ReturnType<typeof vi.fn>;
const updateStatusMock = updateUserStatus as unknown as ReturnType<typeof vi.fn>;
const revokeMock = revokeUserSessions as unknown as ReturnType<typeof vi.fn>;
const auditMock = listAuditLogs as unknown as ReturnType<typeof vi.fn>;

function mockActiveUser(role: "fan" | "admin", status = "active") {
  return {
    select: vi.fn().mockReturnValue({
      lean: vi.fn().mockResolvedValue({
        _id: role === "admin" ? "admin-1" : "fan-1",
        role,
        status,
      }),
    }),
  };
}

function tokenFor(role: "fan" | "admin"): string {
  return jwt.sign(
    { sub: role === "admin" ? "admin-1" : "fan-1", role },
    env.JWT_ACCESS_SECRET,
    { expiresIn: "10m" },
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  userModel.findById.mockImplementation((id: string) =>
    mockActiveUser(id === "admin-1" ? "admin" : "fan"),
  );
});

describe("admin access control", () => {
  it("requires authentication", async () => {
    const response = await request(app).get("/api/admin/users");

    expect(response.status).toBe(401);
    expect(listUsersMock).not.toHaveBeenCalled();
  });

  it("forbids fans and ignores a forged admin role in the token", async () => {
    userModel.findById.mockReturnValue(mockActiveUser("fan"));

    const response = await request(app)
      .get("/api/admin/users")
      .set("Cookie", `accessToken=${tokenFor("admin")}`);

    expect(response.status).toBe(403);
    expect(response.body.error.code).toBe("FORBIDDEN");
    expect(listUsersMock).not.toHaveBeenCalled();
  });

  it("rejects a disabled admin's existing access token", async () => {
    userModel.findById.mockReturnValue(mockActiveUser("admin", "disabled"));

    const response = await request(app)
      .get("/api/admin/users")
      .set("Cookie", `accessToken=${tokenFor("admin")}`);

    expect(response.status).toBe(401);
  });
});

describe("admin user management routes", () => {
  it("lists users with validated pagination filters", async () => {
    listUsersMock.mockResolvedValue({
      users: [],
      pagination: { page: 2, limit: 10, total: 0, totalPages: 0 },
    });

    const response = await request(app)
      .get("/api/admin/users?page=2&limit=10&search=fan&role=fan&status=active")
      .set("Cookie", `accessToken=${tokenFor("admin")}`);

    expect(response.status).toBe(200);
    expect(response.body.pagination.page).toBe(2);
    expect(listUsersMock).toHaveBeenCalledWith({
      page: 2,
      limit: 10,
      search: "fan",
      role: "fan",
      status: "active",
    });
  });

  it("rejects unknown or out-of-range list filters", async () => {
    const unknown = await request(app)
      .get("/api/admin/users?unexpected=1")
      .set("Cookie", `accessToken=${tokenFor("admin")}`);
    expect(unknown.status).toBe(400);

    const tooMany = await request(app)
      .get("/api/admin/users?limit=101")
      .set("Cookie", `accessToken=${tokenFor("admin")}`);
    expect(tooMany.status).toBe(400);
    expect(listUsersMock).not.toHaveBeenCalled();
  });

  it("updates a user's role with audit actor context", async () => {
    updateRoleMock.mockResolvedValue({
      id: targetId,
      name: "Fan",
      email: "fan@example.com",
      role: "admin",
      status: "active",
    });

    const response = await request(app)
      .patch(`/api/admin/users/${targetId}/role`)
      .set("Cookie", `accessToken=${tokenFor("admin")}`)
      .send({ role: "admin" });

    expect(response.status).toBe(200);
    expect(response.body.user.role).toBe("admin");
    expect(updateRoleMock).toHaveBeenCalledWith(
      targetId,
      "admin",
      expect.objectContaining({ actorType: "user", actorId: "admin-1" }),
    );
  });

  it("validates user ids and strict role/status body fields", async () => {
    const badId = await request(app)
      .patch("/api/admin/users/not-an-id/role")
      .set("Cookie", `accessToken=${tokenFor("admin")}`)
      .send({ role: "admin" });
    expect(badId.status).toBe(400);

    const extraField = await request(app)
      .patch(`/api/admin/users/${targetId}/status`)
      .set("Cookie", `accessToken=${tokenFor("admin")}`)
      .send({ status: "disabled", reason: "ignored" });
    expect(extraField.status).toBe(400);
    expect(updateStatusMock).not.toHaveBeenCalled();
  });

  it("propagates self/last-admin conflicts", async () => {
    updateStatusMock.mockRejectedValue(
      new AppError(409, "LAST_ADMIN_PROTECTION", "At least one active admin must remain"),
    );

    const response = await request(app)
      .patch(`/api/admin/users/${targetId}/status`)
      .set("Cookie", `accessToken=${tokenFor("admin")}`)
      .send({ status: "disabled" });

    expect(response.status).toBe(409);
    expect(response.body.error.code).toBe("LAST_ADMIN_PROTECTION");
  });

  it("revokes user sessions", async () => {
    revokeMock.mockResolvedValue({ revokedSessions: 3 });

    const response = await request(app)
      .post(`/api/admin/users/${targetId}/sessions/revoke`)
      .set("Cookie", `accessToken=${tokenFor("admin")}`);

    expect(response.status).toBe(200);
    expect(response.body).toEqual({ revokedSessions: 3 });
  });

  it("lists audit logs with a bounded limit", async () => {
    auditMock.mockResolvedValue([]);

    const response = await request(app)
      .get("/api/admin/audit-logs?limit=20")
      .set("Cookie", `accessToken=${tokenFor("admin")}`);

    expect(response.status).toBe(200);
    expect(response.body).toEqual({ logs: [] });
    expect(auditMock).toHaveBeenCalledWith(20);
  });
});
