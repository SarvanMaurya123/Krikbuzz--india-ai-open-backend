import { runInTransaction } from "../../config/database.js";
import { logger } from "../../config/logger.js";
import { BallModel, type Ball } from "../../models/ball.model.js";
import { MatchModel, type MatchDocument } from "../../models/match.model.js";
import {
  DEMO_MATCH_ID,
  createDemoMatchState,
} from "./demo-match.js";
import type { NextMatchState } from "./simulator.engine.js";

let transactionsAvailable: boolean | null = null;

export function resetTransactionSupportCache(): void {
  transactionsAvailable = null;
}

function isDuplicateKeyError(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    (error as { code?: unknown }).code === 11000
  );
}

function isTransactionUnsupportedError(error: unknown): boolean {
  if (typeof error !== "object" || error === null) return false;
  const candidate = error as {
    code?: unknown;
    codeName?: unknown;
    message?: unknown;
  };
  if (candidate.code === 20) return true;
  if (
    typeof candidate.codeName === "string" &&
    /IllegalOperation/i.test(candidate.codeName)
  ) {
    return true;
  }
  const message =
    typeof candidate.message === "string"
      ? candidate.message.toLowerCase()
      : "";
  return (
    message.includes("transaction numbers are only allowed on a replica set") ||
    message.includes("transactions are not supported") ||
    message.includes("does not support transactions")
  );
}

export async function ensureDemoMatch(): Promise<MatchDocument> {
  const existing = await MatchModel.findById(DEMO_MATCH_ID);
  if (existing) return existing;

  const { _id, createdAt, updatedAt, ...rest } = createDemoMatchState();

  try {
    const created = await MatchModel.findOneAndUpdate(
      { _id: DEMO_MATCH_ID },
      { $setOnInsert: rest },
      { upsert: true, new: true, setDefaultsOnInsert: true },
    );
    if (!created) {
      throw new Error("Failed to create demo match");
    }
    return created;
  } catch (error) {
    if (isDuplicateKeyError(error)) {
      const concurrent = await MatchModel.findById(DEMO_MATCH_ID);
      if (concurrent) return concurrent;
    }
    throw error;
  }
}

function buildCommitUpdate(
  match: MatchDocument,
  next: NextMatchState,
): Record<string, unknown> {
  const set: Record<string, unknown> = {
    status: next.status,
    currentInnings: next.currentInnings,
    currentOver: next.currentOver,
    legalBallsInOver: next.legalBallsInOver,
    scoreboard: next.scoreboard,
    innings: next.innings,
  };
  if (next.generation !== match.simulator.generation) {
    set["simulator.generation"] = next.generation;
  }
  return { $set: set, $inc: { nextSeq: 1 } };
}

function buildCommitFilter(match: MatchDocument, leaseOwner: string) {
  return {
    _id: match._id,
    status: "live" as const,
    nextSeq: match.nextSeq,
    "simulator.generation": match.simulator.generation,
    "simulator.leaseOwner": leaseOwner,
    "simulator.enabled": true,
  };
}

function sameBall(existing: Partial<Ball>, expected: Ball): boolean {
  return (
    existing.matchId === expected.matchId &&
    existing.seq === expected.seq &&
    existing.innings === expected.innings &&
    existing.overIndex === expected.overIndex &&
    existing.deliveryInOver === expected.deliveryInOver &&
    existing.batterId === expected.batterId &&
    existing.nonStrikerId === expected.nonStrikerId &&
    existing.bowlerId === expected.bowlerId &&
    existing.batterRuns === expected.batterRuns &&
    existing.extras === expected.extras &&
    existing.totalRuns === expected.totalRuns &&
    (existing.extraType ?? null) === (expected.extraType ?? null) &&
    existing.isLegalDelivery === expected.isLegalDelivery &&
    existing.isWicket === expected.isWicket &&
    (existing.wicketType ?? null) === (expected.wicketType ?? null) &&
    (existing.dismissedPlayerId ?? null) ===
      (expected.dismissedPlayerId ?? null) &&
    existing.generation === expected.generation
  );
}

export async function commitSimulatedDelivery(
  match: MatchDocument,
  ball: Ball,
  next: NextMatchState,
  leaseOwner: string,
): Promise<MatchDocument | null> {
  const filter = buildCommitFilter(match, leaseOwner);
  const update = buildCommitUpdate(match, next);

  if (transactionsAvailable !== false) {
    try {
      const updated = await runInTransaction(async (session) => {
        const committed = await MatchModel.findOneAndUpdate(filter, update, {
          session,
          new: true,
        });
        if (!committed) return null;
        await BallModel.create([ball], { session });
        return committed;
      });
      transactionsAvailable = true;
      return updated;
    } catch (error) {
      if (isDuplicateKeyError(error)) {
        const existing = await BallModel.findOne({
          matchId: ball.matchId,
          seq: ball.seq,
        }).lean();
        if (!existing || !sameBall(existing, ball)) {
          return null;
        }
        return MatchModel.findOneAndUpdate(filter, update, { new: true });
      }
      if (!isTransactionUnsupportedError(error)) {
        throw error;
      }
      transactionsAvailable = false;
      logger.warn(
        "MongoDB transactions are unavailable; using compare-and-set ball commit",
      );
    }
  }

  try {
    await BallModel.create(ball);
  } catch (error) {
    if (!isDuplicateKeyError(error)) throw error;

    const existing = await BallModel.findOne({
      matchId: ball.matchId,
      seq: ball.seq,
    }).lean();
    if (!existing || !sameBall(existing, ball)) {
      return null;
    }
  }

  const updated = await MatchModel.findOneAndUpdate(filter, update, {
    new: true,
  });
  return updated;
}
