import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../config/logger.js", () => ({
  logger: {
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    debug: vi.fn(),
  },
}));

vi.mock("../config/database.js", () => ({
  runInTransaction: vi.fn(
    async (work: (session: { id: string }) => Promise<unknown>) =>
      work({ id: "session" }),
  ),
}));

vi.mock("../models/match.model.js", () => ({
  MatchModel: {
    findById: vi.fn(),
    findOneAndUpdate: vi.fn(),
    updateOne: vi.fn(),
  },
}));

vi.mock("../models/ball.model.js", () => ({
  BallModel: {
    create: vi.fn(),
    deleteOne: vi.fn(),
  },
}));

vi.mock("../realtime/event-publisher.js", () => ({
  publishBallEvent: vi.fn(),
}));

import { MatchModel } from "../models/match.model.js";
import { BallModel } from "../models/ball.model.js";
import { publishBallEvent } from "../realtime/event-publisher.js";
import { createDemoMatchState } from "../modules/simulator/demo-match.js";
import { resetTransactionSupportCache } from "../modules/simulator/simulator.service.js";
import { SimulatorWorker } from "../modules/simulator/simulator.worker.js";

const matchModel = MatchModel as unknown as {
  findById: ReturnType<typeof vi.fn>;
  findOneAndUpdate: ReturnType<typeof vi.fn>;
  updateOne: ReturnType<typeof vi.fn>;
};

const ballModel = BallModel as unknown as {
  create: ReturnType<typeof vi.fn>;
  deleteOne: ReturnType<typeof vi.fn>;
};

const NOW = new Date("2026-01-01T00:00:00.000Z");

function makeWorker() {
  return new SimulatorWorker({
    matchId: "demo",
    intervalMs: 3000,
    leaseTtlMs: 10000,
    ownerId: "test-owner",
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  resetTransactionSupportCache();
  ballModel.create.mockResolvedValue({});
  matchModel.updateOne.mockResolvedValue({});
});

afterEach(() => {
  vi.useRealTimers();
});

describe("SimulatorWorker.runOnce", () => {
  it("acquires the lease, advances the match and commits one ball", async () => {
    const match = createDemoMatchState(NOW);
    match.simulator.leaseOwner = "test-owner";
    matchModel.findById.mockResolvedValue(match);
    matchModel.findOneAndUpdate
      .mockResolvedValueOnce(match)
      .mockResolvedValueOnce({ ...match, nextSeq: 2 });

    const worker = makeWorker();
    const committed = await worker.runOnce(NOW);

    expect(committed).toBe(true);
    expect(matchModel.findOneAndUpdate).toHaveBeenCalledTimes(2);

    const [filter, update] = matchModel.findOneAndUpdate.mock.calls[1]!;
    expect(filter).toMatchObject({
      _id: "demo",
      status: "live",
      nextSeq: 1,
      "simulator.generation": 1,
      "simulator.leaseOwner": "test-owner",
      "simulator.enabled": true,
    });
    expect(update).toMatchObject({
      $inc: { nextSeq: 1 },
      $set: expect.objectContaining({
        currentInnings: 1,
        status: "live",
      }),
    });

    expect(ballModel.create).toHaveBeenCalledTimes(1);
    const [balls, options] = ballModel.create.mock.calls[0]!;
    expect(balls).toEqual([
      expect.objectContaining({
        matchId: "demo",
        seq: 1,
        generation: 1,
        timestamp: NOW,
      }),
    ]);
    expect(options).toEqual({ session: { id: "session" } });
  });

  it("does not generate when another worker holds the lease", async () => {
    matchModel.findOneAndUpdate.mockResolvedValueOnce(null);

    const committed = await makeWorker().runOnce(NOW);

    expect(committed).toBe(false);
    expect(matchModel.findById).not.toHaveBeenCalled();
    expect(ballModel.create).not.toHaveBeenCalled();
  });

  it("does not generate when the simulator is paused", async () => {
    const match = createDemoMatchState(NOW);
    match.simulator.enabled = false;
    matchModel.findOneAndUpdate.mockResolvedValueOnce(match);
    matchModel.findById.mockResolvedValue(match);

    const committed = await makeWorker().runOnce(NOW);

    expect(committed).toBe(false);
    expect(matchModel.findOneAndUpdate).toHaveBeenCalledTimes(1);
    expect(ballModel.create).not.toHaveBeenCalled();
  });

  it("publishes the committed ball even when the post-commit hook fails", async () => {
    const match = createDemoMatchState(NOW);
    match.simulator.leaseOwner = "test-owner";
    matchModel.findById.mockResolvedValue(match);
    matchModel.findOneAndUpdate
      .mockResolvedValueOnce(match)
      .mockResolvedValueOnce({ ...match, nextSeq: 2 });
    const afterCommit = vi.fn().mockRejectedValue(new Error("AI enqueue down"));
    const worker = new SimulatorWorker({
      matchId: "demo",
      intervalMs: 3000,
      leaseTtlMs: 10000,
      ownerId: "test-owner",
      afterCommit,
    });

    await expect(worker.runOnce(NOW)).resolves.toBe(true);

    expect(afterCommit).toHaveBeenCalledTimes(1);
    expect(publishBallEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        matchId: "demo",
        seq: 1,
        totalRuns: expect.any(Number),
      }),
    );
  });

  it("skips generation when compare-and-set rejects a stale write", async () => {
    const match = createDemoMatchState(NOW);
    matchModel.findOneAndUpdate
      .mockResolvedValueOnce(match)
      .mockResolvedValueOnce(null);
    matchModel.findById.mockResolvedValue(match);

    const committed = await makeWorker().runOnce(NOW);

    expect(committed).toBe(false);
    expect(ballModel.create).not.toHaveBeenCalled();
  });
});

describe("SimulatorWorker scheduling", () => {
  it("emits immediately and schedules the next ball within the interval", async () => {
    vi.useFakeTimers();
    const worker = makeWorker();
    const runOnceSpy = vi
      .spyOn(worker, "runOnce")
      .mockResolvedValue(true);

    worker.start();
    await vi.advanceTimersByTimeAsync(0);
    expect(runOnceSpy).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(2999);
    expect(runOnceSpy).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(1);
    expect(runOnceSpy).toHaveBeenCalledTimes(2);

    await worker.stop();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(runOnceSpy).toHaveBeenCalledTimes(2);
  });
});
