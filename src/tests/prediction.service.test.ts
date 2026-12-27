import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../config/database.js", () => ({
  runInTransaction: vi.fn(
    async (work: (session: { id: string }) => Promise<unknown>) =>
      work({ id: "test-session" }),
  ),
}));

vi.mock("../config/logger.js", () => ({
  logger: {
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    debug: vi.fn(),
  },
}));

vi.mock("../models/match.model.js", () => ({
  MatchModel: {
    findById: vi.fn(),
    findOneAndUpdate: vi.fn(),
  },
}));

vi.mock("../models/prediction.model.js", () => ({
  PredictionModel: {
    exists: vi.fn(),
    create: vi.fn(),
    find: vi.fn(),
    findOneAndUpdate: vi.fn(),
    updateMany: vi.fn(),
    deleteOne: vi.fn(),
  },
}));

vi.mock("../models/ball.model.js", () => ({
  BallModel: {
    find: vi.fn(),
  },
}));

vi.mock("../models/leaderboard.model.js", () => ({
  UserMatchScoreModel: {
    findOneAndUpdate: vi.fn(),
  },
}));

import { BallModel } from "../models/ball.model.js";
import { UserMatchScoreModel } from "../models/leaderboard.model.js";
import { MatchModel } from "../models/match.model.js";
import { PredictionModel } from "../models/prediction.model.js";
import { buildDemoTeams } from "../modules/simulator/demo-match.js";
import { createScoreboard } from "../modules/scoring/scoring.js";
import {
  handleCommittedDeliveryForPredictions,
  lockPredictionsForOver,
  resetPredictionTransactionSupportCache,
  scorePredictionsForOver,
  submitPrediction,
} from "../modules/predictions/prediction.service.js";

const matchModel = MatchModel as unknown as {
  findById: ReturnType<typeof vi.fn>;
  findOneAndUpdate: ReturnType<typeof vi.fn>;
};
const predictionModel = PredictionModel as unknown as {
  exists: ReturnType<typeof vi.fn>;
  create: ReturnType<typeof vi.fn>;
  find: ReturnType<typeof vi.fn>;
  findOneAndUpdate: ReturnType<typeof vi.fn>;
  updateMany: ReturnType<typeof vi.fn>;
  deleteOne: ReturnType<typeof vi.fn>;
};
const ballModel = BallModel as unknown as {
  find: ReturnType<typeof vi.fn>;
};
const scoreModel = UserMatchScoreModel as unknown as {
  findOneAndUpdate: ReturnType<typeof vi.fn>;
};

const teams = buildDemoTeams();
const NOW = new Date("2026-01-01T12:00:00.000Z");

function makeMatch(overrides: Record<string, unknown> = {}) {
  return {
    _id: "demo",
    status: "live",
    totalOvers: 20,
    teams,
    currentInnings: 1,
    currentOver: 5,
    legalBallsInOver: 0,
    nextSeq: 1,
    predictionRevision: 3,
    scoreboard: createScoreboard(teams.home, teams.away),
    innings: [],
    simulator: { enabled: true, generation: 1 },
    createdAt: NOW,
    updatedAt: NOW,
    ...overrides,
  };
}

function makeQuery(result: unknown) {
  const promise = Promise.resolve(result);
  const query: Record<string, unknown> = {
    session: vi.fn(() => query),
    select: vi.fn(() => query),
    lean: vi.fn(() => Promise.resolve(result)),
    then: promise.then.bind(promise),
    catch: promise.catch.bind(promise),
    finally: promise.finally.bind(promise),
  };
  return query;
}

beforeEach(() => {
  vi.clearAllMocks();
  resetPredictionTransactionSupportCache();
  predictionModel.exists.mockResolvedValue(null);
  predictionModel.create.mockImplementation(async (document: unknown) => {
    if (Array.isArray(document)) {
      return [{ ...(document[0] as object), _id: "prediction-1" }];
    }
    return { ...(document as object), _id: "prediction-1" };
  });
  predictionModel.updateMany.mockResolvedValue({ modifiedCount: 1 });
  matchModel.findOneAndUpdate.mockImplementation(() =>
    makeQuery(makeMatch({ predictionRevision: 4 })),
  );
  scoreModel.findOneAndUpdate.mockImplementation(() =>
    makeQuery({ matchId: "demo" }),
  );
});

describe("submitPrediction", () => {
  it("creates an open prediction while atomically contending on match state", async () => {
    matchModel.findById.mockResolvedValue(makeMatch());

    const prediction = await submitPrediction("demo", "user-1", {
      innings: 1,
      over: 5,
      bucket: "6-10",
    });

    expect(prediction).toMatchObject({
      id: "prediction-1",
      matchId: "demo",
      userId: "user-1",
      innings: 1,
      over: 5,
      overIndex: 5,
      bucket: "6-10",
      status: "open",
      points: null,
      actualRuns: null,
    });

    expect(matchModel.findOneAndUpdate).toHaveBeenCalledWith(
      {
        _id: "demo",
        status: "live",
        currentInnings: 1,
        currentOver: 5,
        legalBallsInOver: 0,
        "scoreboard.deliveriesInOver": 0,
      },
      { $inc: { predictionRevision: 1 } },
      { new: true },
    );
    expect(predictionModel.create).toHaveBeenCalledWith(
      [
        expect.objectContaining({
          matchId: "demo",
          userId: "user-1",
          innings: 1,
          overIndex: 5,
          bucket: "6-10",
          status: "open",
        }),
      ],
      { session: { id: "test-session" } },
    );
  });

  it("rejects duplicate predictions for the same user and over", async () => {
    matchModel.findById.mockResolvedValue(makeMatch());
    predictionModel.exists.mockResolvedValue({ _id: "existing" });

    await expect(
      submitPrediction("demo", "user-1", {
        innings: 1,
        over: 5,
        bucket: "0-5",
      }),
    ).rejects.toMatchObject({
      statusCode: 409,
      code: "PREDICTION_EXISTS",
    });
    expect(matchModel.findOneAndUpdate).not.toHaveBeenCalled();
    expect(predictionModel.create).not.toHaveBeenCalled();
  });

  it("rejects submissions once the over has started in a concurrent race", async () => {
    matchModel.findById.mockResolvedValue(makeMatch());
    matchModel.findOneAndUpdate.mockImplementation(() => makeQuery(null));

    await expect(
      submitPrediction("demo", "user-1", {
        innings: 1,
        over: 5,
        bucket: "6-10",
      }),
    ).rejects.toMatchObject({
      statusCode: 409,
      code: "PREDICTION_LOCKED",
    });
    expect(predictionModel.create).not.toHaveBeenCalled();
  });

  it("rejects predictions for an over that is not the upcoming over", async () => {
    matchModel.findById.mockResolvedValue(makeMatch());

    await expect(
      submitPrediction("demo", "user-1", {
        innings: 1,
        over: 4,
        bucket: "6-10",
      }),
    ).rejects.toMatchObject({ statusCode: 409, code: "PREDICTION_LOCKED" });
    await expect(
      submitPrediction("demo", "user-1", {
        innings: 1,
        over: 6,
        bucket: "6-10",
      }),
    ).rejects.toMatchObject({ statusCode: 400, code: "OVER_NOT_OPEN" });
    expect(matchModel.findOneAndUpdate).not.toHaveBeenCalled();
  });

  it("rejects predictions when the current over is no longer at delivery zero", async () => {
    matchModel.findById.mockResolvedValue(
      makeMatch({ legalBallsInOver: 1 }),
    );

    await expect(
      submitPrediction("demo", "user-1", {
        innings: 1,
        over: 5,
        bucket: "6-10",
      }),
    ).rejects.toMatchObject({ statusCode: 409, code: "PREDICTION_LOCKED" });
    expect(predictionModel.create).not.toHaveBeenCalled();
  });
});

describe("prediction lifecycle locking and scoring", () => {
  it("locks all open predictions for an over atomically", async () => {
    predictionModel.updateMany.mockResolvedValue({ modifiedCount: 2 });

    const modified = await lockPredictionsForOver("demo", 1, 5);

    expect(modified).toBe(2);
    expect(predictionModel.updateMany).toHaveBeenCalledWith(
      { matchId: "demo", innings: 1, overIndex: 5, status: "open" },
      { $set: { status: "locked" } },
    );
  });

  it("scores locked predictions once and recomputes the aggregate idempotently", async () => {
    ballModel.find.mockReturnValue(
      makeQuery([{ totalRuns: 3 }, { totalRuns: 4 }]),
    );
    let scored = false;
    predictionModel.find.mockImplementation((filter: {
      status?: string | { $in?: string[] };
    }) => {
      if (filter.status === "scored") {
        return makeQuery(scored ? [{ points: 10 }] : []);
      }
      return makeQuery([
        {
          _id: "prediction-1",
          matchId: "demo",
          userId: "user-1",
          innings: 1,
          overIndex: 5,
          bucket: "6-10",
          status: scored ? "scored" : "locked",
        },
      ]);
    });
    predictionModel.findOneAndUpdate.mockImplementation(() => {
      if (scored) return makeQuery(null);
      scored = true;
      return makeQuery({ status: "scored", points: 10 });
    });

    await scorePredictionsForOver("demo", 1, 5, NOW);

    expect(predictionModel.findOneAndUpdate).toHaveBeenCalledWith(
      { _id: "prediction-1", status: "locked" },
      {
        $set: {
          status: "scored",
          points: 10,
          actualRuns: 7,
          scoredAt: NOW,
        },
      },
      { new: true },
    );
    expect(scoreModel.findOneAndUpdate).toHaveBeenCalledWith(
      { matchId: "demo", userId: "user-1" },
      {
        $set: {
          totalPoints: 10,
          correctPredictions: 1,
          adjacentPredictions: 0,
          predictionCount: 1,
          updatedAt: NOW,
        },
      },
      expect.objectContaining({ upsert: true }),
    );

    await scorePredictionsForOver("demo", 1, 5, NOW);

    const lastAggregateUpdate =
      scoreModel.findOneAndUpdate.mock.calls.at(-1)![1] as {
        $set: Record<string, unknown>;
      };
    expect(lastAggregateUpdate.$set.totalPoints).toBe(10);
    expect(predictionModel.updateMany).not.toHaveBeenCalled();
  });

  it("awards adjacent points when the predicted bucket is one away", async () => {
    ballModel.find.mockReturnValue(
      makeQuery([{ totalRuns: 6 }, { totalRuns: 6 }]),
    );
    predictionModel.find.mockImplementation((filter: {
      status?: string | { $in?: string[] };
    }) => {
      if (filter.status === "scored") {
        return makeQuery([{ points: 3 }]);
      }
      return makeQuery([
        {
          _id: "prediction-2",
          matchId: "demo",
          userId: "user-2",
          innings: 1,
          overIndex: 5,
          bucket: "6-10",
          status: "locked",
        },
      ]);
    });
    predictionModel.findOneAndUpdate.mockReturnValue(
      makeQuery({ status: "scored", points: 3 }),
    );

    await scorePredictionsForOver("demo", 1, 5, NOW);

    expect(predictionModel.findOneAndUpdate).toHaveBeenCalledWith(
      { _id: "prediction-2", status: "locked" },
      {
        $set: {
          status: "scored",
          points: 3,
          actualRuns: 12,
          scoredAt: NOW,
        },
      },
      { new: true },
    );
    expect(scoreModel.findOneAndUpdate).toHaveBeenCalledWith(
      { matchId: "demo", userId: "user-2" },
      expect.objectContaining({
        $set: expect.objectContaining({
          totalPoints: 3,
          correctPredictions: 0,
          adjacentPredictions: 1,
        }),
      }),
      expect.objectContaining({ upsert: true }),
    );
  });

  it("locks on the first delivery and scores when the over completes", async () => {
    const firstDelivery = {
      matchId: "demo",
      innings: 1,
      overIndex: 5,
      deliveryInOver: 1,
      isLegalDelivery: false,
    };
    await handleCommittedDeliveryForPredictions(firstDelivery, {
      legalBallsInOver: 1,
    });
    expect(predictionModel.updateMany).toHaveBeenCalledTimes(1);
    expect(ballModel.find).not.toHaveBeenCalled();

    predictionModel.updateMany.mockClear();
    ballModel.find.mockReturnValue(makeQuery([{ totalRuns: 2 }]));
    predictionModel.find.mockReturnValue(makeQuery([]));

    const lastDelivery = {
      matchId: "demo",
      innings: 1,
      overIndex: 5,
      deliveryInOver: 6,
      isLegalDelivery: true,
    };
    await handleCommittedDeliveryForPredictions(lastDelivery, {
      legalBallsInOver: 0,
    });
    expect(predictionModel.updateMany).not.toHaveBeenCalled();
    expect(ballModel.find).toHaveBeenCalledWith({
      matchId: "demo",
      innings: 1,
      overIndex: 5,
    });
  });
});
