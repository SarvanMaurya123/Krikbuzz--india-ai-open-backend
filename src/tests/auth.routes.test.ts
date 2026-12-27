import { createHash } from "node:crypto";
import bcrypt from "bcryptjs";
import jwt from "jsonwebtoken";
import request from "supertest";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../models/user.model.js", () => ({
  UserModel: {
    exists: vi.fn(),
    create: vi.fn(),
    findOne: vi.fn(),
    findById: vi.fn(),
  },
}));

vi.mock("../models/refresh-token.model.js", () => ({
  RefreshTokenModel: {
    create: vi.fn(),
    findOneAndDelete: vi.fn(),
    deleteOne: vi.fn(),
  },
}));

vi.mock("../config/database.js", () => ({
  runInTransaction: vi.fn(async (work: (session: { id: string }) => Promise<unknown>) =>
    work({ id: "test-session" }),
  ),
}));

vi.mock("../modules/chat/rate-limit.service.js", () => ({
  consumeRateLimit: vi.fn(),
}));

import { createApp } from "../app";
import { env } from "../config/env";
import { RefreshTokenModel } from "../models/refresh-token.model.js";
import { UserModel } from "../models/user.model.js";
import { consumeRateLimit } from "../modules/chat/rate-limit.service.js";

const userModel = UserModel as unknown as {
  exists: ReturnType<typeof vi.fn>;
  create: ReturnType<typeof vi.fn>;
  findOne: ReturnType<typeof vi.fn>;
  findById: ReturnType<typeof vi.fn>;
};

const refreshTokenModel = RefreshTokenModel as unknown as {
  create: ReturnType<typeof vi.fn>;
  findOneAndDelete: ReturnType<typeof vi.fn>;
  deleteOne: ReturnType<typeof vi.fn>;
};

const consumeRateLimitMock = consumeRateLimit as unknown as ReturnType<
  typeof vi.fn
>;

const app = createApp();

const fanUser = {
  _id: "user-1",
  name: "Cricket Fan",
  email: "fan@example.com",
  role: "fan",
  status: "active",
};

function mockUserQuery(user: unknown) {
  return { select: vi.fn().mockResolvedValue(user) };
}

function mockAuthUser(user: unknown) {
  const selectResult = { lean: vi.fn().mockResolvedValue(user) };
  return {
    select: vi.fn().mockReturnValue(selectResult),
    lean: vi.fn().mockResolvedValue(user),
    then(
      onFulfilled: (value: unknown) => unknown,
      onRejected?: (reason: unknown) => unknown,
    ) {
      return Promise.resolve(user).then(onFulfilled, onRejected);
    },
  };
}

function hashToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

function setCookies(response: request.Response): string {
  const header = response.headers["set-cookie"];
  return Array.isArray(header) ? header.join(";") : String(header ?? "");
}

beforeEach(() => {
  vi.clearAllMocks();
  refreshTokenModel.create.mockResolvedValue({});
  consumeRateLimitMock.mockResolvedValue({
    allowed: true,
    limit: 30,
    remaining: 29,
    retryAfterMs: 0,
  });
});

describe("POST /api/auth/signup", () => {
  it("registers a user as fan and issues bearer token and cookies", async () => {
    userModel.exists.mockResolvedValue(null);
    userModel.create.mockResolvedValue(fanUser);

    const response = await request(app).post("/api/auth/signup").send({
      name: "Cricket Fan",
      email: "Fan@Example.com",
      password: "password123",
      role: "admin",
    });

    expect(response.status).toBe(201);
    expect(typeof response.body.token).toBe("string");
    expect(response.body.user).toEqual({
      id: "user-1",
      name: "Cricket Fan",
      email: "fan@example.com",
      role: "fan",
    });
    const cookies = setCookies(response);
    expect(cookies).toContain("accessToken=");
    expect(cookies).toContain("refreshToken=");
    expect(refreshTokenModel.create).toHaveBeenCalledTimes(1);

    expect(userModel.exists).toHaveBeenCalledWith({ email: "fan@example.com" });
    expect(userModel.create.mock.calls[0]?.[0]).not.toHaveProperty("role");
    expect(userModel.create.mock.calls[0]?.[0]).not.toHaveProperty("password");
  });

  it("returns 409 when the email is already registered", async () => {
    userModel.exists.mockResolvedValue({ _id: "existing" });

    const response = await request(app).post("/api/auth/signup").send({
      name: "Cricket Fan",
      email: "fan@example.com",
      password: "password123",
    });

    expect(response.status).toBe(409);
    expect(response.body.error.code).toBe("EMAIL_TAKEN");
    expect(userModel.create).not.toHaveBeenCalled();
    expect(refreshTokenModel.create).not.toHaveBeenCalled();
  });

  it("returns 400 for invalid input", async () => {
    const response = await request(app).post("/api/auth/signup").send({
      name: "A",
      email: "bad-email",
      password: "short",
    });

    expect(response.status).toBe(400);
    expect(response.body.error.code).toBe("VALIDATION_ERROR");
  });
});

describe("POST /api/auth/login", () => {
  it("logs in with valid credentials and sets auth cookies", async () => {
    const passwordHash = await bcrypt.hash("password123", 4);
    userModel.findOne.mockReturnValue(
      mockUserQuery({ ...fanUser, passwordHash }),
    );

    const response = await request(app).post("/api/auth/login").send({
      email: "fan@example.com",
      password: "password123",
    });

    expect(response.status).toBe(200);
    expect(typeof response.body.token).toBe("string");
    expect(response.body.user).toEqual({
      id: "user-1",
      name: "Cricket Fan",
      email: "fan@example.com",
      role: "fan",
    });

    const cookies = setCookies(response);
    expect(cookies).toContain("accessToken=");
    expect(cookies).toContain("refreshToken=");
    expect(refreshTokenModel.create).toHaveBeenCalledTimes(1);
  });

  it("returns 401 for a wrong password", async () => {
    const passwordHash = await bcrypt.hash("password123", 4);
    userModel.findOne.mockReturnValue(
      mockUserQuery({ ...fanUser, passwordHash }),
    );

    const response = await request(app).post("/api/auth/login").send({
      email: "fan@example.com",
      password: "wrong-password",
    });

    expect(response.status).toBe(401);
    expect(response.body.error.code).toBe("INVALID_CREDENTIALS");
    expect(refreshTokenModel.create).not.toHaveBeenCalled();
  });

  it("returns 401 for an unknown email with the same message", async () => {
    userModel.findOne.mockReturnValue(mockUserQuery(null));

    const response = await request(app).post("/api/auth/login").send({
      email: "nobody@example.com",
      password: "password123",
    });

    expect(response.status).toBe(401);
    expect(response.body.error.message).toBe("Invalid email or password");
  });

  it("returns 429 with Retry-After when login is rate limited", async () => {
    consumeRateLimitMock.mockResolvedValueOnce({
      allowed: false,
      limit: 30,
      remaining: 0,
      retryAfterMs: 12_000,
    });

    const response = await request(app).post("/api/auth/login").send({
      email: "fan@example.com",
      password: "password123",
    });

    expect(response.status).toBe(429);
    expect(response.body.error.code).toBe("RATE_LIMITED");
    expect(response.headers["retry-after"]).toBe("12");
    expect(userModel.findOne).not.toHaveBeenCalled();
  });
});

describe("POST /api/auth/refresh", () => {
  it("rotates the refresh token and issues a new access token", async () => {
    refreshTokenModel.findOneAndDelete.mockResolvedValue({ userId: "user-1" });
    userModel.findById.mockReturnValue({
      session: vi.fn().mockResolvedValue(fanUser),
    });

    const response = await request(app)
      .post("/api/auth/refresh")
      .set("Cookie", "refreshToken=old-refresh-token");

    expect(response.status).toBe(200);
    expect(typeof response.body.token).toBe("string");
    expect(response.body.user.id).toBe("user-1");
    expect(refreshTokenModel.findOneAndDelete).toHaveBeenCalledWith(
      {
        tokenHash: hashToken("old-refresh-token"),
        expiresAt: { $gt: expect.any(Date) },
      },
      { session: { id: "test-session" } },
    );
    expect(refreshTokenModel.create).toHaveBeenCalledWith(
      [expect.objectContaining({ userId: "user-1" })],
      { session: { id: "test-session" } },
    );

    const cookies = setCookies(response);
    expect(cookies).toContain("accessToken=");
    expect(cookies).toContain("refreshToken=");
  });

  it("returns 401 when the refresh token cookie is missing", async () => {
    const response = await request(app).post("/api/auth/refresh");

    expect(response.status).toBe(401);
    expect(response.body.error.code).toBe("INVALID_REFRESH_TOKEN");
    expect(refreshTokenModel.findOneAndDelete).not.toHaveBeenCalled();
  });

  it("returns 401 and clears cookies when the refresh token is invalid", async () => {
    refreshTokenModel.findOneAndDelete.mockResolvedValue(null);

    const response = await request(app)
      .post("/api/auth/refresh")
      .set("Cookie", "refreshToken=invalid-token");

    expect(response.status).toBe(401);
    expect(response.body.error.code).toBe("INVALID_REFRESH_TOKEN");
    expect(setCookies(response)).toContain("accessToken=;");
    expect(refreshTokenModel.create).not.toHaveBeenCalled();
  });
});

describe("POST /api/auth/logout", () => {
  it("revokes the stored refresh token and clears cookies", async () => {
    refreshTokenModel.deleteOne.mockResolvedValue({});

    const response = await request(app)
      .post("/api/auth/logout")
      .set("Cookie", "refreshToken=active-refresh-token");

    expect(response.status).toBe(200);
    expect(refreshTokenModel.deleteOne).toHaveBeenCalledWith({
      tokenHash: hashToken("active-refresh-token"),
    });
    expect(setCookies(response)).toContain("refreshToken=;");
  });
});

describe("GET /api/auth/me", () => {
  it("returns the current user for a valid access token cookie", async () => {
    const token = jwt.sign(
      { sub: "user-1", role: "fan" },
      env.JWT_ACCESS_SECRET,
      { expiresIn: "10m" },
    );
    userModel.findById.mockReturnValue(mockAuthUser(fanUser));

    const response = await request(app)
      .get("/api/auth/me")
      .set("Cookie", `accessToken=${token}`);

    expect(response.status).toBe(200);
    expect(response.body.user).toEqual({
      id: "user-1",
      name: "Cricket Fan",
      email: "fan@example.com",
      role: "fan",
    });
  });

  it("returns the current user for a valid Bearer authorization header", async () => {
    const token = jwt.sign(
      { sub: "user-1", role: "fan" },
      env.JWT_ACCESS_SECRET,
      { expiresIn: "10m" },
    );
    userModel.findById.mockReturnValue(mockAuthUser(fanUser));

    const response = await request(app)
      .get("/api/auth/me")
      .set("Authorization", `Bearer ${token}`);

    expect(response.status).toBe(200);
    expect(response.body.user).toEqual({
      id: "user-1",
      name: "Cricket Fan",
      email: "fan@example.com",
      role: "fan",
    });
  });

  it("returns 401 when the token belongs to a disabled user", async () => {
    const token = jwt.sign(
      { sub: "user-1", role: "admin" },
      env.JWT_ACCESS_SECRET,
      { expiresIn: "10m" },
    );
    userModel.findById.mockReturnValue(
      mockAuthUser({ ...fanUser, role: "admin", status: "disabled" }),
    );

    const response = await request(app)
      .get("/api/auth/me")
      .set("Cookie", `accessToken=${token}`);

    expect(response.status).toBe(401);
    expect(response.body.error.code).toBe("UNAUTHORIZED");
  });

  it("returns 401 without an access token cookie", async () => {
    const response = await request(app).get("/api/auth/me");

    expect(response.status).toBe(401);
    expect(response.body.error.code).toBe("UNAUTHORIZED");
  });

  it("returns 401 for an invalid access token", async () => {
    const response = await request(app)
      .get("/api/auth/me")
      .set("Cookie", "accessToken=not-a-valid-token");

    expect(response.status).toBe(401);
    expect(response.body.error.code).toBe("INVALID_TOKEN");
  });
});
