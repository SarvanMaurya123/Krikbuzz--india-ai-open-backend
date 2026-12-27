import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../models/match.model.js", () => ({
  MatchModel: {
    exists: vi.fn(),
  },
}));

vi.mock("../models/leaderboard.model.js", () => ({
  UserMatchScoreModel: {
    find: vi.fn(),
  },
}));

vi.mock("../models/user.model.js", () => ({
  UserModel: {
    find: vi.fn(),
  },
}));

import { UserMatchScoreModel } from "../models/leaderboard.model.js";
import { MatchModel } from "../models/match.model.js";
import { UserModel } from "../models/user.model.js";
import { getLeaderboard } from "../modules/leaderboard/leaderboard.service.js";

const matchModel = MatchModel as unknown as { exists: ReturnType<typeof vi.fn> };
const scoreModel = UserMatchScoreModel as unknown as {
  find: ReturnType<typeof vi.fn>;
};
const userModel = UserModel as unknown as { find: ReturnType<typeof vi.fn> };

function mockScoreQuery(docs: unknown[]) {
  scoreModel.find.mockReturnValue({ lean: vi.fn().mockResolvedValue(docs) });
}

function mockUserQuery(users: unknown[]) {
  const lean = vi.fn().mockResolvedValue(users);
  const select = vi.fn().mockReturnValue({ lean });
  userModel.find.mockReturnValue({ select });
  return { select, lean };
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe("getLeaderboard", () => {
  it("returns a deterministic ranking and does not expose private user fields", async () => {
    const updatedAt = new Date("2026-01-01T00:00:00.000Z");
    matchModel.exists.mockResolvedValue({ _id: "demo" });
    mockScoreQuery([
      {
        userId: "user-c",
        totalPoints: 10,
        correctPredictions: 1,
        adjacentPredictions: 0,
        predictionCount: 1,
        updatedAt,
      },
      {
        userId: "user-b",
        totalPoints: 13,
        correctPredictions: 1,
        adjacentPredictions: 1,
        predictionCount: 2,
        updatedAt,
      },
      {
        userId: "user-a",
        totalPoints: 13,
        correctPredictions: 2,
        adjacentPredictions: 0,
        predictionCount: 2,
        updatedAt,
      },
      {
        userId: "user-d",
        totalPoints: 13,
        correctPredictions: 1,
        adjacentPredictions: 1,
        predictionCount: 2,
        updatedAt,
      },
    ]);
    mockUserQuery([
      { _id: "user-a", name: "Aarav", email: "a@example.com", passwordHash: "x" },
      { _id: "user-b", name: "Bhavna", email: "b@example.com", passwordHash: "x" },
      { _id: "user-c", name: "Chirag", email: "c@example.com", passwordHash: "x" },
      { _id: "user-d", name: "Divya", email: "d@example.com", passwordHash: "x" },
    ]);

    const leaderboard = await getLeaderboard("demo");

    expect(leaderboard.map((entry) => [entry.rank, entry.userId, entry.name])).toEqual([
      [1, "user-a", "Aarav"],
      [2, "user-b", "Bhavna"],
      [3, "user-d", "Divya"],
      [4, "user-c", "Chirag"],
    ]);
    expect(leaderboard[0]).toMatchObject({
      totalPoints: 13,
      correctPredictions: 2,
      adjacentPredictions: 0,
      predictionCount: 2,
    });
    for (const entry of leaderboard) {
      expect(entry).not.toHaveProperty("email");
      expect(entry).not.toHaveProperty("passwordHash");
    }
  });

  it("returns 404 when the match does not exist", async () => {
    matchModel.exists.mockResolvedValue(null);

    await expect(getLeaderboard("missing")).rejects.toMatchObject({
      statusCode: 404,
      code: "MATCH_NOT_FOUND",
    });
    expect(scoreModel.find).not.toHaveBeenCalled();
  });

  it("falls back to a public display name when the user record is absent", async () => {
    matchModel.exists.mockResolvedValue({ _id: "demo" });
    mockScoreQuery([
      { userId: "user-1", totalPoints: 3, correctPredictions: 0, updatedAt: new Date() },
    ]);
    mockUserQuery([]);

    const [entry] = await getLeaderboard("demo");
    expect(entry).toMatchObject({ name: "Cricket Fan", totalPoints: 3 });
  });
});
