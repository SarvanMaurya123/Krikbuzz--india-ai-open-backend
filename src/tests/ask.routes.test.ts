import jwt from "jsonwebtoken";
import request from "supertest";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../modules/ask/ask.service.js", () => ({
  askMatch: vi.fn(),
}));

vi.mock("../jobs/commentary.worker.js", () => ({
  reprocessFailedCommentary: vi.fn(),
}));

vi.mock("../models/user.model.js", () => ({
  UserModel: {
    findById: vi.fn(),
  },
}));

import { createApp } from "../app.js";
import { env } from "../config/env.js";
import { UserModel } from "../models/user.model.js";
import { reprocessFailedCommentary } from "../jobs/commentary.worker.js";
import { askMatch } from "../modules/ask/ask.service.js";
import { AppError } from "../shared/errors/app-error.js";

const app = createApp();
const askMatchMock = askMatch as unknown as ReturnType<typeof vi.fn>;
const reprocessMock = reprocessFailedCommentary as unknown as ReturnType<
  typeof vi.fn
>;
const userModel = UserModel as unknown as {
  findById: ReturnType<typeof vi.fn>;
};

function mockActiveUser(role: "fan" | "admin") {
  return {
    select: vi.fn().mockReturnValue({
      lean: vi.fn().mockResolvedValue({
        _id: role === "admin" ? "admin-1" : "user-1",
        role,
        status: "active",
      }),
    }),
  };
}

function tokenFor(role: "fan" | "admin"): string {
  return jwt.sign(
    { sub: role === "admin" ? "admin-1" : "user-1", role },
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

describe("POST /api/matches/:id/ask", () => {
  it("returns a grounded answer and normalizes the question", async () => {
    askMatchMock.mockResolvedValue({
      answer: "Kabir Shah is the top scorer with 55 runs from 32 balls.",
    });

    const response = await request(app)
      .post("/api/matches/demo/ask")
      .send({ question: "  Who   is the top scorer?  " });

    expect(response.status).toBe(200);
    expect(response.body).toEqual({
      answer: "Kabir Shah is the top scorer with 55 runs from 32 balls.",
    });
    expect(askMatchMock).toHaveBeenCalledWith(
      "demo",
      "Who is the top scorer?",
      expect.any(String),
    );
  });

  it("returns a refusal answer with HTTP 200", async () => {
    askMatchMock.mockResolvedValue({
      answer: "That information is not available in the stored match data yet.",
    });

    const response = await request(app)
      .post("/api/matches/demo/ask")
      .send({ question: "Who won the toss?" });

    expect(response.status).toBe(200);
    expect(response.body.answer).toContain("not available");
  });

  it("validates and normalizes the question body strictly", async () => {
    const whitespace = await request(app)
      .post("/api/matches/demo/ask")
      .send({ question: "   " });
    expect(whitespace.status).toBe(400);
    expect(whitespace.body.error.code).toBe("VALIDATION_ERROR");

    const tooLong = await request(app)
      .post("/api/matches/demo/ask")
      .send({ question: "x".repeat(501) });
    expect(tooLong.status).toBe(400);

    const extraField = await request(app)
      .post("/api/matches/demo/ask")
      .send({ question: "What is the score?", extra: true });
    expect(extraField.status).toBe(400);

    expect(askMatchMock).not.toHaveBeenCalled();
  });

  it("propagates match-not-found and rate-limit errors", async () => {
    askMatchMock.mockRejectedValueOnce(
      new AppError(404, "MATCH_NOT_FOUND", "Match not found"),
    );
    const missing = await request(app)
      .post("/api/matches/missing/ask")
      .send({ question: "What is the score?" });
    expect(missing.status).toBe(404);
    expect(missing.body.error.code).toBe("MATCH_NOT_FOUND");

    askMatchMock.mockRejectedValueOnce(
      new AppError(429, "RATE_LIMITED", "Too many Ask Match requests", {
        "Retry-After": "3",
      }),
    );
    const limited = await request(app)
      .post("/api/matches/demo/ask")
      .send({ question: "What is the score?" });
    expect(limited.status).toBe(429);
    expect(limited.headers["retry-after"]).toBe("3");
  });
});

describe("POST /api/matches/:id/commentary/:seq/reprocess", () => {
  it("allows an admin to requeue a terminally failed commentary job", async () => {
    reprocessMock.mockResolvedValue(undefined);

    const response = await request(app)
      .post("/api/matches/demo/commentary/12/reprocess")
      .set("Cookie", `accessToken=${tokenFor("admin")}`);

    expect(response.status).toBe(202);
    expect(response.body).toEqual({ status: "queued" });
    expect(reprocessMock).toHaveBeenCalledWith("demo", 12);
  });

  it("requires authentication and the admin role", async () => {
    const unauthenticated = await request(app).post(
      "/api/matches/demo/commentary/12/reprocess",
    );
    expect(unauthenticated.status).toBe(401);

    const fan = await request(app)
      .post("/api/matches/demo/commentary/12/reprocess")
      .set("Cookie", `accessToken=${tokenFor("fan")}`);
    expect(fan.status).toBe(403);
    expect(reprocessMock).not.toHaveBeenCalled();
  });

  it("maps missing and non-failed commentary errors", async () => {
    reprocessMock.mockRejectedValueOnce(
      new AppError(404, "COMMENTARY_NOT_FOUND", "Commentary job not found"),
    );
    const missing = await request(app)
      .post("/api/matches/demo/commentary/12/reprocess")
      .set("Cookie", `accessToken=${tokenFor("admin")}`);
    expect(missing.status).toBe(404);

    reprocessMock.mockRejectedValueOnce(
      new AppError(
        409,
        "COMMENTARY_NOT_FAILED",
        "Only terminally failed commentary can be reprocessed",
      ),
    );
    const conflict = await request(app)
      .post("/api/matches/demo/commentary/12/reprocess")
      .set("Cookie", `accessToken=${tokenFor("admin")}`);
    expect(conflict.status).toBe(409);
  });
});
