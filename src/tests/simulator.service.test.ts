import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../config/logger.js", () => ({
  logger: {
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    debug: vi.fn(),
  },
}));

vi.mock("../config/database.js", () => ({
  runInTransaction: vi.fn(),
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
    findOne: vi.fn(),
  },
}));

import { runInTransaction } from "../config/database.js";
import { BallModel } from "../models/ball.model.js";
import {
  MatchModel,
  type MatchDocument,
} from "../models/match.model.js";
import { createDemoMatchState } from "../modules/simulator/demo-match.js";
import {
  advanceMatch,
  createSeededRng,
  seedForDelivery,
} from "../modules/simulator/simulator.engine.js";
import {
  commitSimulatedDelivery,
  ensureDemoMatch,
  resetTransactionSupportCache,
} from "../modules/simulator/simulator.service.js";

const matchModel = MatchModel as unknown as {
  findById: ReturnType<typeof vi.fn>;
  findOneAndUpdate: ReturnType<typeof vi.fn>;
};

const ballModel = BallModel as unknown as {
  create: ReturnType<typeof vi.fn>;
  findOne: ReturnType<typeof vi.fn>;
};

const runInTransactionMock = runInTransaction as unknown as ReturnType<
  typeof vi.fn
>;

const NOW = new Date("2026-01-01T00:00:00.000Z");

function deliveryForTest() {
  const match = createDemoMatchState(NOW);
  const rng = createSeededRng(seedForDelivery("demo", 1, match.nextSeq));
  const { ball, next } = advanceMatch(match, rng, NOW);
  return {
    match: match as unknown as MatchDocument,
    ball,
    next,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  resetTransactionSupportCache();
  ballModel.create.mockResolvedValue({});
});

describe("commitSimulatedDelivery", () => {
  it("commits the ball and match atomically when transactions work", async () => {
    const { match, ball, next } = deliveryForTest();
    const updated = { ...match, nextSeq: 2 };
    runInTransactionMock.mockImplementation(
      async (work: (session: { id: string }) => Promise<unknown>) =>
        work({ id: "session" }),
    );
    matchModel.findOneAndUpdate.mockResolvedValue(updated);

    const result = await commitSimulatedDelivery(match, ball, next, "owner-1");

    expect(result).toBe(updated);
    expect(matchModel.findOneAndUpdate).toHaveBeenCalledWith(
      expect.objectContaining({
        _id: "demo",
        nextSeq: 1,
        "simulator.leaseOwner": "owner-1",
      }),
      expect.objectContaining({
        $set: expect.objectContaining({
          status: next.status,
          scoreboard: next.scoreboard,
          innings: next.innings,
        }),
        $inc: { nextSeq: 1 },
      }),
      { session: { id: "session" }, new: true },
    );
    expect(ballModel.create).toHaveBeenCalledWith([ball], {
      session: { id: "session" },
    });
  });

  it("falls back to compare-and-set on standalone MongoDB", async () => {
    const { match, ball, next } = deliveryForTest();
    const updated = { ...match, nextSeq: 2 };
    runInTransactionMock.mockRejectedValueOnce(
      Object.assign(
        new Error(
          "Transaction numbers are only allowed on a replica set member or mongos",
        ),
        { code: 20 },
      ),
    );
    matchModel.findOneAndUpdate.mockResolvedValueOnce(updated);

    const result = await commitSimulatedDelivery(match, ball, next, "owner-1");

    expect(result).toBe(updated);
    expect(runInTransactionMock).toHaveBeenCalledTimes(1);
    expect(ballModel.create).toHaveBeenCalledWith(ball);
    expect(matchModel.findOneAndUpdate).toHaveBeenCalledWith(
      expect.any(Object),
      expect.any(Object),
      { new: true },
    );

    runInTransactionMock.mockClear();
    matchModel.findOneAndUpdate.mockResolvedValueOnce(updated);
    const second = await commitSimulatedDelivery(match, ball, next, "owner-1");
    expect(second).toBe(updated);
    expect(runInTransactionMock).not.toHaveBeenCalled();
  });

  it("recovers when a transactional commit sees an already-persisted deterministic ball", async () => {
    const { match, ball, next } = deliveryForTest();
    const updated = { ...match, nextSeq: 2 };
    runInTransactionMock.mockRejectedValueOnce(
      Object.assign(new Error("duplicate key"), { code: 11000 }),
    );
    ballModel.findOne.mockReturnValue({
      lean: vi.fn().mockResolvedValue(ball),
    });
    matchModel.findOneAndUpdate.mockResolvedValueOnce(updated);

    const result = await commitSimulatedDelivery(match, ball, next, "owner-1");

    expect(result).toBe(updated);
    expect(matchModel.findOneAndUpdate).toHaveBeenCalledWith(
      expect.objectContaining({
        _id: "demo",
        nextSeq: 1,
        "simulator.leaseOwner": "owner-1",
      }),
      expect.objectContaining({ $inc: { nextSeq: 1 } }),
      { new: true },
    );
  });

  it("returns null when the compare-and-set loses after inserting the ball", async () => {
    const { match, ball, next } = deliveryForTest();
    runInTransactionMock.mockRejectedValueOnce(
      Object.assign(new Error("transactions are not supported"), { code: 20 }),
    );
    matchModel.findOneAndUpdate.mockResolvedValueOnce(null);

    const result = await commitSimulatedDelivery(match, ball, next, "owner-1");

    expect(result).toBeNull();
    expect(ballModel.create).toHaveBeenCalledWith(ball);
  });

  it("recovers an interrupted standalone commit from the deterministic duplicate", async () => {
    const { match, ball, next } = deliveryForTest();
    const updated = { ...match, nextSeq: 2 };
    runInTransactionMock.mockRejectedValueOnce(
      Object.assign(new Error("transactions are not supported"), { code: 20 }),
    );
    ballModel.create.mockRejectedValueOnce(
      Object.assign(new Error("dup"), { code: 11000 }),
    );
    ballModel.findOne.mockReturnValue({
      lean: vi.fn().mockResolvedValue(ball),
    });
    matchModel.findOneAndUpdate.mockResolvedValueOnce(updated);

    const result = await commitSimulatedDelivery(match, ball, next, "owner-1");

    expect(result).toBe(updated);
    expect(ballModel.findOne).toHaveBeenCalledWith({
      matchId: "demo",
      seq: ball.seq,
    });
    expect(matchModel.findOneAndUpdate).toHaveBeenCalledTimes(1);
  });

  it("rejects a conflicting duplicate ball with different content", async () => {
    const { match, ball, next } = deliveryForTest();
    runInTransactionMock.mockRejectedValueOnce(
      Object.assign(new Error("transactions are not supported"), { code: 20 }),
    );
    ballModel.create.mockRejectedValueOnce(
      Object.assign(new Error("dup"), { code: 11000 }),
    );
    ballModel.findOne.mockReturnValue({
      lean: vi.fn().mockResolvedValue({ ...ball, totalRuns: 99 }),
    });

    const result = await commitSimulatedDelivery(match, ball, next, "owner-1");

    expect(result).toBeNull();
    expect(matchModel.findOneAndUpdate).not.toHaveBeenCalled();
  });
});

describe("ensureDemoMatch", () => {
  it("returns an existing demo match", async () => {
    const existing = createDemoMatchState(NOW);
    matchModel.findById.mockResolvedValue(existing);

    const result = await ensureDemoMatch();

    expect(result).toBe(existing);
    expect(matchModel.findOneAndUpdate).not.toHaveBeenCalled();
  });

  it("creates the demo match with the exact id when missing", async () => {
    const created = createDemoMatchState(NOW);
    matchModel.findById.mockResolvedValue(null);
    matchModel.findOneAndUpdate.mockResolvedValue(created);

    const result = await ensureDemoMatch();

    expect(result).toBe(created);
    const [filter, update, options] = matchModel.findOneAndUpdate.mock.calls[0]!;
    expect(filter).toEqual({ _id: "demo" });
    expect(update.$setOnInsert).toMatchObject({
      status: "live",
      format: "T20",
      totalOvers: 20,
      currentInnings: 1,
      nextSeq: 1,
    });
    expect(update.$setOnInsert).not.toHaveProperty("_id");
    expect(options).toMatchObject({ upsert: true, new: true });
  });
});
