import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../models/commentary-job.model.js", () => ({
  CommentaryJobModel: {
    updateOne: vi.fn(),
    findOneAndUpdate: vi.fn(),
    exists: vi.fn(),
  },
}));

vi.mock("../models/commentary.model.js", () => ({
  CommentaryModel: {
    create: vi.fn(),
    findOne: vi.fn(),
    updateOne: vi.fn(),
  },
}));

vi.mock("../models/ball.model.js", () => ({
  BallModel: {
    findOne: vi.fn(),
  },
}));

vi.mock("../models/match.model.js", () => ({
  MatchModel: {
    findById: vi.fn(),
  },
}));

import {
  CommentaryGenerationError,
  type BallCommentaryInput,
} from "../providers/ai/ai-provider.js";
import { BallModel, type Ball } from "../models/ball.model.js";
import { CommentaryJobModel } from "../models/commentary-job.model.js";
import { CommentaryModel } from "../models/commentary.model.js";
import { MatchModel } from "../models/match.model.js";
import { createDemoMatchState } from "../modules/simulator/demo-match.js";
import {
  CommentaryWorker,
  enqueueBallCommentary,
  reprocessFailedCommentary,
} from "../jobs/commentary.worker.js";
import type { CommentaryEvent } from "../realtime/protocol.js";
import { matchStream } from "../realtime/match-stream.js";

const jobModel = CommentaryJobModel as unknown as {
  updateOne: ReturnType<typeof vi.fn>;
  findOneAndUpdate: ReturnType<typeof vi.fn>;
  exists: ReturnType<typeof vi.fn>;
};
const commentaryModel = CommentaryModel as unknown as {
  create: ReturnType<typeof vi.fn>;
  findOne: ReturnType<typeof vi.fn>;
  updateOne: ReturnType<typeof vi.fn>;
};
const ballModel = BallModel as unknown as {
  findOne: ReturnType<typeof vi.fn>;
};
const matchModel = MatchModel as unknown as {
  findById: ReturnType<typeof vi.fn>;
};

const NOW = new Date("2026-01-01T00:00:10.000Z");
const OWNER = "test-owner";

function makeBall(): Ball {
  const match = createDemoMatchState(NOW);
  return {
    matchId: "demo",
    seq: 1,
    innings: 1,
    overIndex: 0,
    deliveryInOver: 1,
    batterId: match.scoreboard.strikerId,
    nonStrikerId: match.scoreboard.nonStrikerId,
    bowlerId: match.scoreboard.bowlerId,
    batterRuns: 4,
    extras: 0,
    totalRuns: 4,
    extraType: null,
    isLegalDelivery: true,
    isWicket: false,
    wicketType: null,
    dismissedPlayerId: null,
    generation: 1,
    timestamp: NOW,
  };
}

function makeJob(overrides: Record<string, unknown> = {}) {
  return {
    _id: "job-1",
    matchId: "demo",
    seq: 1,
    status: "processing",
    attempts: 1,
    maxAttempts: 3,
    nextAttemptAt: NOW,
    lockedBy: OWNER,
    lockedUntil: new Date(NOW.getTime() + 30_000),
    lastErrorCode: null,
    ...overrides,
  };
}

function makeWorker(provider?: {
  name?: string;
  generateBallCommentary: (
    input: BallCommentaryInput,
  ) => Promise<string>;
}) {
  return new CommentaryWorker({
    ownerId: OWNER,
    maxAttempts: 3,
    retryBaseMs: 1000,
    retryMaxMs: 30_000,
    leaseMs: 30_000,
    provider: provider
      ? {
          name: provider.name,
          generateBallCommentary: provider.generateBallCommentary,
        }
      : undefined,
  });
}

function mockClaimAndTransition(
  claimed: ReturnType<typeof makeJob>,
  transitioned: ReturnType<typeof makeJob>,
) {
  jobModel.findOneAndUpdate
    .mockResolvedValueOnce(claimed)
    .mockResolvedValueOnce(transitioned);
}

beforeEach(() => {
  vi.clearAllMocks();
  const match = createDemoMatchState(NOW);
  const ball = makeBall();
  ballModel.findOne.mockResolvedValue(ball);
  matchModel.findById.mockResolvedValue(match);
  commentaryModel.create.mockResolvedValue({});
  commentaryModel.findOne.mockResolvedValue(null);
  commentaryModel.updateOne.mockResolvedValue({});
  jobModel.updateOne.mockResolvedValue({});
});

describe("enqueueBallCommentary", () => {
  it("idempotently enqueues one durable job per persisted ball", async () => {
    await enqueueBallCommentary({ matchId: "demo", seq: 1 }, NOW);

    expect(jobModel.updateOne).toHaveBeenCalledWith(
      { matchId: "demo", seq: 1 },
      {
        $setOnInsert: expect.objectContaining({
          matchId: "demo",
          seq: 1,
          status: "queued",
          attempts: 0,
          nextAttemptAt: NOW,
          lockedBy: null,
          lockedUntil: null,
        }),
      },
      { upsert: true },
    );
  });

  it("treats a concurrent unique-key race as an idempotent enqueue", async () => {
    jobModel.updateOne.mockRejectedValueOnce(
      Object.assign(new Error("duplicate"), { code: 11000 }),
    );

    await expect(
      enqueueBallCommentary({ matchId: "demo", seq: 1 }, NOW),
    ).resolves.toBeUndefined();
  });
});

describe("reprocessFailedCommentary", () => {
  it("resets only terminally failed jobs back to queued", async () => {
    jobModel.findOneAndUpdate.mockResolvedValueOnce({ _id: "job-1" });

    await reprocessFailedCommentary("demo", 1, NOW);

    expect(jobModel.findOneAndUpdate).toHaveBeenCalledWith(
      { matchId: "demo", seq: 1, status: "failed" },
      {
        $set: {
          status: "queued",
          attempts: 0,
          nextAttemptAt: NOW,
          lockedBy: null,
          lockedUntil: null,
          lastErrorCode: null,
        },
      },
      { new: true },
    );
  });

  it("returns 404 for an unknown commentary job", async () => {
    jobModel.findOneAndUpdate.mockResolvedValueOnce(null);
    jobModel.exists.mockResolvedValueOnce(null);

    await expect(
      reprocessFailedCommentary("demo", 99, NOW),
    ).rejects.toMatchObject({
      statusCode: 404,
      code: "COMMENTARY_NOT_FOUND",
    });
  });

  it("returns 409 when the job is not failed", async () => {
    jobModel.findOneAndUpdate.mockResolvedValueOnce(null);
    jobModel.exists.mockResolvedValueOnce({ _id: "job-1" });

    await expect(
      reprocessFailedCommentary("demo", 1, NOW),
    ).rejects.toMatchObject({
      statusCode: 409,
      code: "COMMENTARY_NOT_FAILED",
    });
  });
});

describe("CommentaryWorker", () => {
  it("claims a due job, generates from ball data, persists before publishing, and completes", async () => {
    const order: string[] = [];
    const events: CommentaryEvent[] = [];
    const claimed = makeJob();
    const completed = makeJob({ status: "completed", lockedBy: null });
    mockClaimAndTransition(claimed, completed);
    commentaryModel.create.mockImplementation(async () => {
      order.push("persist");
      return {};
    });
    const unsubscribe = matchStream.subscribe("demo", (event) => {
      if (event.type === "commentary") {
        order.push("broadcast");
        events.push(event.event);
      }
    });
    const provider = {
      name: "test-provider",
      generateBallCommentary: vi.fn().mockResolvedValue("  A crisp drive for four!  "),
    };

    const processed = await makeWorker(provider).runOnce(NOW);

    expect(processed).toBe(1);
    expect(provider.generateBallCommentary).toHaveBeenCalledWith(
      expect.objectContaining({
        matchId: "demo",
        seq: 1,
        innings: 1,
        over: 0,
        deliveryInOver: 1,
        totalRuns: 4,
        batterRuns: 4,
        extras: 0,
        extraType: null,
        isWicket: false,
        isLegalDelivery: true,
        batterName: "Aarav Mehta",
        bowlerName: expect.any(String),
      }),
    );
    expect(provider.generateBallCommentary).not.toHaveBeenCalledWith(
      expect.objectContaining({ text: expect.any(String) }),
    );
    expect(commentaryModel.create).toHaveBeenCalledWith({
      matchId: "demo",
      seq: 1,
      text: "A crisp drive for four!",
      provider: "test-provider",
      status: "completed",
      createdAt: NOW,
    });
    expect(order).toEqual(["persist", "broadcast"]);
    expect(events).toEqual([
      {
        type: "commentary",
        matchId: "demo",
        seq: 1,
        data: {
          text: "A crisp drive for four!",
          provider: "test-provider",
          createdAt: NOW.toISOString(),
        },
      },
    ]);

    const [claimFilter, claimUpdate] = jobModel.findOneAndUpdate.mock.calls[0]!;
    expect(claimFilter).toEqual({
      $or: [
        { status: "queued", nextAttemptAt: { $lte: NOW } },
        { status: "processing", lockedUntil: { $lte: NOW } },
      ],
    });
    expect(claimUpdate).toMatchObject({
      $set: {
        status: "processing",
        lockedBy: OWNER,
        lockedUntil: new Date(NOW.getTime() + 30_000),
      },
      $inc: { attempts: 1 },
    });
    unsubscribe();
  });

  it("requeues transient failures with bounded exponential backoff and no broadcast", async () => {
    const claimed = makeJob({ attempts: 2 });
    const requeuedJob = makeJob({
      status: "queued",
      attempts: 2,
      lockedBy: null,
      lastErrorCode: "COMMENTARY_PROVIDER_UNAVAILABLE",
    });
    mockClaimAndTransition(claimed, requeuedJob);
    const events: CommentaryEvent[] = [];
    const unsubscribe = matchStream.subscribe("demo", (event) => {
      if (event.type === "commentary") events.push(event.event);
    });
    const provider = {
      generateBallCommentary: vi
        .fn()
        .mockRejectedValue(new Error("provider timeout")),
    };

    await makeWorker(provider).runOnce(NOW);

    expect(jobModel.findOneAndUpdate).toHaveBeenNthCalledWith(
      2,
      {
        _id: "job-1",
        matchId: "demo",
        seq: 1,
        status: "processing",
        lockedBy: OWNER,
      },
      {
        $set: {
          status: "queued",
          nextAttemptAt: new Date(NOW.getTime() + 2000),
          lockedBy: null,
          lockedUntil: null,
          lastErrorCode: "COMMENTARY_PROVIDER_ERROR",
        },
      },
      { new: true },
    );
    expect(commentaryModel.create).not.toHaveBeenCalled();
    expect(commentaryModel.updateOne).not.toHaveBeenCalled();
    expect(events).toEqual([]);
    unsubscribe();
  });

  it("marks terminal failure at the attempt limit and records a failed commentary", async () => {
    const claimed = makeJob({ attempts: 3, maxAttempts: 3 });
    const failedJob = makeJob({
      status: "failed",
      attempts: 3,
      lockedBy: null,
      lastErrorCode: "COMMENTARY_PROVIDER_UNAVAILABLE",
    });
    mockClaimAndTransition(claimed, failedJob);
    const events: CommentaryEvent[] = [];
    const unsubscribe = matchStream.subscribe("demo", (event) => {
      if (event.type === "commentary") events.push(event.event);
    });
    const provider = {
      generateBallCommentary: vi.fn().mockRejectedValue(new Error("down")),
    };

    await makeWorker(provider).runOnce(NOW);

    expect(jobModel.findOneAndUpdate).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({ _id: "job-1", status: "processing" }),
      {
        $set: {
          status: "failed",
          lockedBy: null,
          lockedUntil: null,
          lastErrorCode: "COMMENTARY_PROVIDER_ERROR",
        },
      },
      { new: true },
    );
    expect(commentaryModel.updateOne).toHaveBeenCalledWith(
      { matchId: "demo", seq: 1 },
      {
        $setOnInsert: {
          matchId: "demo",
          seq: 1,
          text: "",
          provider: "unavailable",
          status: "failed",
          createdAt: NOW,
        },
      },
      { upsert: true },
    );
    expect(commentaryModel.create).not.toHaveBeenCalled();
    expect(events).toEqual([]);
    unsubscribe();
  });

  it("marks non-retryable provider failures terminal immediately", async () => {
    const claimed = makeJob({ attempts: 1, maxAttempts: 3 });
    const failedJob = makeJob({
      status: "failed",
      attempts: 1,
      lockedBy: null,
      lastErrorCode: "COMMENTARY_PROVIDER_REJECTED",
    });
    mockClaimAndTransition(claimed, failedJob);
    const provider = {
      generateBallCommentary: vi
        .fn()
        .mockRejectedValue(
          new CommentaryGenerationError(
            "bad request",
            false,
            "COMMENTARY_PROVIDER_REJECTED",
          ),
        ),
    };

    await makeWorker(provider).runOnce(NOW);

    expect(jobModel.findOneAndUpdate).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({ _id: "job-1" }),
      {
        $set: {
          status: "failed",
          lockedBy: null,
          lockedUntil: null,
          lastErrorCode: "COMMENTARY_PROVIDER_REJECTED",
        },
      },
      { new: true },
    );
    expect(commentaryModel.updateOne).toHaveBeenCalledTimes(1);
  });

  it("updates an existing failed commentary record when reprocessing succeeds", async () => {
    const claimed = makeJob();
    const completed = makeJob({ status: "completed", lockedBy: null });
    mockClaimAndTransition(claimed, completed);
    commentaryModel.create.mockRejectedValueOnce(
      Object.assign(new Error("duplicate"), { code: 11000 }),
    );
    commentaryModel.findOne.mockResolvedValueOnce({
      status: "failed",
    });
    const events: CommentaryEvent[] = [];
    const unsubscribe = matchStream.subscribe("demo", (event) => {
      if (event.type === "commentary") events.push(event.event);
    });
    const provider = {
      name: "test-provider",
      generateBallCommentary: vi.fn().mockResolvedValue("Recovered line."),
    };

    await makeWorker(provider).runOnce(NOW);

    expect(commentaryModel.updateOne).toHaveBeenCalledWith(
      { matchId: "demo", seq: 1, status: "failed" },
      {
        $set: {
          text: "Recovered line.",
          provider: "test-provider",
          status: "completed",
          createdAt: NOW,
        },
      },
    );
    expect(events).toHaveLength(1);
    expect(events[0]?.data.text).toBe("Recovered line.");
    unsubscribe();
  });

  it("does not overwrite an existing completed commentary result and publishes the stored text", async () => {
    const claimed = makeJob();
    const completed = makeJob({ status: "completed", lockedBy: null });
    mockClaimAndTransition(claimed, completed);
    const storedAt = new Date("2025-12-31T23:59:59.000Z");
    commentaryModel.create.mockRejectedValueOnce(
      Object.assign(new Error("duplicate"), { code: 11000 }),
    );
    commentaryModel.findOne.mockResolvedValueOnce({
      status: "completed",
      text: "Stored line.",
      provider: "original-provider",
      createdAt: storedAt,
    });
    const events: CommentaryEvent[] = [];
    const unsubscribe = matchStream.subscribe("demo", (event) => {
      if (event.type === "commentary") events.push(event.event);
    });
    const provider = {
      name: "test-provider",
      generateBallCommentary: vi.fn().mockResolvedValue("New line."),
    };

    await makeWorker(provider).runOnce(NOW);

    expect(commentaryModel.updateOne).not.toHaveBeenCalled();
    expect(events).toEqual([
      {
        type: "commentary",
        matchId: "demo",
        seq: 1,
        data: {
          text: "Stored line.",
          provider: "original-provider",
          createdAt: storedAt.toISOString(),
        },
      },
    ]);
    unsubscribe();
  });

  it("marks a missing persisted ball as terminally failed without calling the provider", async () => {
    const claimed = makeJob();
    const failedJob = makeJob({ status: "failed", lockedBy: null });
    mockClaimAndTransition(claimed, failedJob);
    ballModel.findOne.mockResolvedValueOnce(null);
    const provider = { generateBallCommentary: vi.fn() };

    await makeWorker(provider).runOnce(NOW);

    expect(provider.generateBallCommentary).not.toHaveBeenCalled();
    expect(jobModel.findOneAndUpdate).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({ _id: "job-1" }),
      {
        $set: {
          status: "failed",
          lockedBy: null,
          lockedUntil: null,
          lastErrorCode: "BALL_NOT_FOUND",
        },
      },
      { new: true },
    );
    expect(commentaryModel.updateOne).toHaveBeenCalledTimes(1);
  });

  it("fails an expired lease that has already exhausted its attempts without another provider call", async () => {
    const claimed = makeJob({ attempts: 4, maxAttempts: 3 });
    const failedJob = makeJob({ status: "failed", attempts: 4, lockedBy: null });
    mockClaimAndTransition(claimed, failedJob);
    const provider = { generateBallCommentary: vi.fn() };

    await makeWorker(provider).runOnce(NOW);

    expect(provider.generateBallCommentary).not.toHaveBeenCalled();
    expect(jobModel.findOneAndUpdate).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({ _id: "job-1" }),
      expect.objectContaining({
        $set: expect.objectContaining({
          status: "failed",
          lastErrorCode: "COMMENTARY_ATTEMPTS_EXHAUSTED",
        }),
      }),
      { new: true },
    );
  });

  it("returns zero when no job is due", async () => {
    jobModel.findOneAndUpdate.mockResolvedValueOnce(null);
    const provider = { generateBallCommentary: vi.fn() };

    await expect(makeWorker(provider).runOnce(NOW)).resolves.toBe(0);
    expect(provider.generateBallCommentary).not.toHaveBeenCalled();
  });
});
