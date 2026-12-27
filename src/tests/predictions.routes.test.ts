import jwt from "jsonwebtoken";
import request from "supertest";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../modules/predictions/prediction.service.js", () => ({
  submitPrediction: vi.fn(),
}));

vi.mock("../modules/predictions/prediction-insight.service.js", () => ({
  generatePredictionInsight: vi.fn(),
}));

vi.mock("../modules/leaderboard/leaderboard.service.js", () => ({
  getLeaderboard: vi.fn(),
}));

vi.mock("../modules/chat/chat.service.js", () => ({
  postChatMessage: vi.fn(),
}));

vi.mock("../models/user.model.js", () => ({
  UserModel: {
    findById: vi.fn(),
  },
}));

import { createApp } from "../app.js";
import { env } from "../config/env.js";
import { UserModel } from "../models/user.model.js";
import { postChatMessage } from "../modules/chat/chat.service.js";
import { getLeaderboard } from "../modules/leaderboard/leaderboard.service.js";
import { submitPrediction } from "../modules/predictions/prediction.service.js";
import { generatePredictionInsight } from "../modules/predictions/prediction-insight.service.js";
import { AppError } from "../shared/errors/app-error.js";

const app = createApp();
const submitPredictionMock = submitPrediction as unknown as ReturnType<
  typeof vi.fn
>;
const generatePredictionInsightMock =
  generatePredictionInsight as unknown as ReturnType<typeof vi.fn>;
const getLeaderboardMock = getLeaderboard as unknown as ReturnType<typeof vi.fn>;
const postChatMessageMock = postChatMessage as unknown as ReturnType<typeof vi.fn>;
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

describe("POST /api/matches/:id/predictions/insight", () => {
  it("returns a verified AI prediction insight", async () => {
    generatePredictionInsightMock.mockResolvedValue({
      bucket: "11+",
      confidence: 0.78,
      reasoning: "The current run rate and recent momentum favor a high-scoring over.",
      source: "gemini",
      generatedAt: "2026-01-01T00:00:00.000Z",
      basis: {
        runRate: 10,
        recentRuns: 18,
        recentWickets: 0,
        recentDeliveries: 6,
      },
    });

    const response = await request(app)
      .post("/api/matches/demo/predictions/insight")
      .send({ innings: 1, over: 5 });

    expect(response.status).toBe(200);
    expect(response.body.insight.bucket).toBe("11+");
    expect(generatePredictionInsightMock).toHaveBeenCalledWith("demo", {
      innings: 1,
      over: 5,
    });
  });

  it("validates insight input strictly", async () => {
    const response = await request(app)
      .post("/api/matches/demo/predictions/insight")
      .send({ innings: 1, over: 5, extra: true });

    expect(response.status).toBe(400);
    expect(response.body.error.code).toBe("VALIDATION_ERROR");
    expect(generatePredictionInsightMock).not.toHaveBeenCalled();
  });
});

describe("POST /api/matches/:id/predictions", () => {
  it("returns 201 for an authenticated fan", async () => {
    submitPredictionMock.mockResolvedValue({
      id: "prediction-1",
      status: "open",
      bucket: "6-10",
    });

    const response = await request(app)
      .post("/api/matches/demo/predictions")
      .set("Cookie", `accessToken=${tokenFor("fan")}`)
      .send({ innings: 1, over: 5, bucket: "6-10" });

    expect(response.status).toBe(201);
    expect(response.body).toEqual({
      prediction: { id: "prediction-1", status: "open", bucket: "6-10" },
    });
    expect(submitPredictionMock).toHaveBeenCalledWith("demo", "user-1", {
      innings: 1,
      over: 5,
      bucket: "6-10",
    });
  });

  it("requires authentication", async () => {
    const response = await request(app)
      .post("/api/matches/demo/predictions")
      .send({ innings: 1, over: 5, bucket: "6-10" });

    expect(response.status).toBe(401);
    expect(submitPredictionMock).not.toHaveBeenCalled();
  });

  it("forbids admins from submitting fan predictions", async () => {
    const response = await request(app)
      .post("/api/matches/demo/predictions")
      .set("Cookie", `accessToken=${tokenFor("admin")}`)
      .send({ innings: 1, over: 5, bucket: "6-10" });

    expect(response.status).toBe(403);
    expect(response.body.error.code).toBe("FORBIDDEN");
  });

  it("validates the prediction input", async () => {
    const response = await request(app)
      .post("/api/matches/demo/predictions")
      .set("Cookie", `accessToken=${tokenFor("fan")}`)
      .send({ innings: 1, over: 5, bucket: "bad" });

    expect(response.status).toBe(400);
    expect(response.body.error.code).toBe("VALIDATION_ERROR");
    expect(submitPredictionMock).not.toHaveBeenCalled();
  });
});

describe("GET /api/matches/:id/leaderboard", () => {
  it("returns leaderboard data", async () => {
    getLeaderboardMock.mockResolvedValue([
      {
        rank: 1,
        userId: "user-1",
        name: "Cricket Fan",
        totalPoints: 10,
      },
    ]);

    const response = await request(app).get("/api/matches/demo/leaderboard");

    expect(response.status).toBe(200);
    expect(response.body.leaderboard).toHaveLength(1);
    expect(getLeaderboardMock).toHaveBeenCalledWith("demo");
  });
});

describe("POST /api/matches/:id/chat", () => {
  it("persists approved chat and returns 201", async () => {
    postChatMessageMock.mockResolvedValue({
      id: "message-1",
      matchId: "demo",
      user: { id: "user-1", name: "Cricket Fan" },
      text: "What a six!",
      createdAt: "2026-12-22T12:00:00.000Z",
    });

    const response = await request(app)
      .post("/api/matches/demo/chat")
      .set("Cookie", `accessToken=${tokenFor("fan")}`)
      .send({ text: "  What a six!  " });

    expect(response.status).toBe(201);
    expect(response.body.message.text).toBe("What a six!");
    expect(postChatMessageMock).toHaveBeenCalledWith(
      "demo",
      "user-1",
      "What a six!",
    );
  });

  it("requires authentication", async () => {
    const response = await request(app)
      .post("/api/matches/demo/chat")
      .send({ text: "What a six!" });

    expect(response.status).toBe(401);
    expect(postChatMessageMock).not.toHaveBeenCalled();
  });

  it("validates and normalizes chat text", async () => {
    const response = await request(app)
      .post("/api/matches/demo/chat")
      .set("Cookie", `accessToken=${tokenFor("fan")}`)
      .send({ text: "   " });

    expect(response.status).toBe(400);
    expect(postChatMessageMock).not.toHaveBeenCalled();
  });

  it("returns 422 for blocked content", async () => {
    postChatMessageMock.mockRejectedValue(
      new AppError(422, "MESSAGE_BLOCKED", "Message violates chat policy"),
    );

    const response = await request(app)
      .post("/api/matches/demo/chat")
      .set("Cookie", `accessToken=${tokenFor("fan")}`)
      .send({ text: "blocked" });

    expect(response.status).toBe(422);
    expect(response.body.error.code).toBe("MESSAGE_BLOCKED");
  });

  it("returns 429 with Retry-After", async () => {
    postChatMessageMock.mockRejectedValue(
      new AppError(429, "RATE_LIMITED", "Too many chat messages", {
        "Retry-After": "4",
      }),
    );

    const response = await request(app)
      .post("/api/matches/demo/chat")
      .set("Cookie", `accessToken=${tokenFor("fan")}`)
      .send({ text: "What a six!" });

    expect(response.status).toBe(429);
    expect(response.headers["retry-after"]).toBe("4");
  });
});
