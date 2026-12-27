import type { ClientSession } from "mongoose";
import { runInTransaction } from "../../config/database.js";
import { logger } from "../../config/logger.js";
import { BallModel, type Ball } from "../../models/ball.model.js";
import {
  UserMatchScoreModel,
} from "../../models/leaderboard.model.js";
import { MatchModel, type MatchDocument } from "../../models/match.model.js";
import {
  PredictionModel,
  type Prediction,
} from "../../models/prediction.model.js";
import { AppError } from "../../shared/errors/app-error.js";
import {
  bucketForRuns,
  scorePrediction,
} from "../scoring/scoring.js";
import type { NextMatchState } from "../simulator/simulator.engine.js";
import type { CreatePredictionInput } from "./prediction.validation.js";

let transactionsAvailable: boolean | null = null;

export function resetPredictionTransactionSupportCache(): void {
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

function withSession<T extends { session(session: ClientSession): T }>(
  query: T,
  session?: ClientSession,
): T {
  return session ? query.session(session) : query;
}

function serializePrediction(prediction: Prediction & { _id?: unknown }) {
  return {
    id:
      prediction._id === undefined
        ? undefined
        : String(prediction._id),
    matchId: prediction.matchId,
    userId: String(prediction.userId),
    innings: prediction.innings,
    over: prediction.overIndex,
    overIndex: prediction.overIndex,
    bucket: prediction.bucket,
    status: prediction.status,
    points: prediction.points ?? null,
    actualRuns: prediction.actualRuns ?? null,
    createdAt: prediction.createdAt,
    scoredAt: prediction.scoredAt ?? null,
  };
}

function isOverEligible(
  match: Pick<
    MatchDocument,
    | "status"
    | "currentInnings"
    | "currentOver"
    | "legalBallsInOver"
    | "scoreboard"
  >,
  input: CreatePredictionInput,
): boolean {
  return (
    match.status === "live" &&
    match.currentInnings === input.innings &&
    match.currentOver === input.over &&
    match.legalBallsInOver === 0 &&
    (match.scoreboard?.deliveriesInOver ?? 0) === 0
  );
}

function validateEligibleMatch(
  match: MatchDocument | null,
  input: CreatePredictionInput,
): asserts match is MatchDocument {
  if (!match) {
    throw new AppError(404, "MATCH_NOT_FOUND", "Match not found");
  }

  if (match.status !== "live") {
    throw new AppError(409, "PREDICTION_LOCKED", "Predictions are not open for this match");
  }

  if (match.currentInnings !== input.innings) {
    throw new AppError(400, "INVALID_INNINGS", "Innings is not active");
  }

  if (input.over < match.currentOver) {
    throw new AppError(409, "PREDICTION_LOCKED", "The over has already started");
  }

  if (input.over > match.currentOver) {
    throw new AppError(
      400,
      "OVER_NOT_OPEN",
      "Predictions are only open for the upcoming over",
    );
  }

  if (match.currentOver >= match.totalOvers) {
    throw new AppError(409, "PREDICTION_LOCKED", "The over has already started");
  }

  if (!isOverEligible(match, input)) {
    throw new AppError(409, "PREDICTION_LOCKED", "The over has already started");
  }
}

export async function submitPrediction(
  matchId: string,
  userId: string,
  input: CreatePredictionInput,
) {
  const match = await MatchModel.findById(matchId);
  validateEligibleMatch(match, input);

  const existing = await PredictionModel.exists({
    matchId,
    innings: input.innings,
    overIndex: input.over,
    userId,
  });
  if (existing) {
    throw new AppError(
      409,
      "PREDICTION_EXISTS",
      "A prediction already exists for this over",
    );
  }

  const predictionDoc: Prediction = {
    matchId,
    userId: userId as unknown as Prediction["userId"],
    innings: input.innings,
    overIndex: input.over,
    bucket: input.bucket,
    status: "open",
    createdAt: new Date(),
  };

  const claimFilter = {
    _id: matchId,
    status: "live" as const,
    currentInnings: input.innings,
    currentOver: input.over,
    legalBallsInOver: 0,
    "scoreboard.deliveriesInOver": 0,
  };

  if (transactionsAvailable !== false) {
    try {
      const created = await runInTransaction(async (session) => {
        const claimed = await withSession(
          MatchModel.findOneAndUpdate(
            claimFilter,
            { $inc: { predictionRevision: 1 } },
            { new: true },
          ),
          session,
        );
        if (!claimed) {
          throw new AppError(
            409,
            "PREDICTION_LOCKED",
            "The over has already started",
          );
        }

        const [document] = await PredictionModel.create([predictionDoc], {
          session,
        });
        if (!document) {
          throw new Error("Failed to create prediction");
        }
        return document;
      });
      transactionsAvailable = true;
      return serializePrediction(created);
    } catch (error) {
      if (error instanceof AppError) throw error;
      if (isDuplicateKeyError(error)) {
        throw new AppError(
          409,
          "PREDICTION_EXISTS",
          "A prediction already exists for this over",
        );
      }
      if (!isTransactionUnsupportedError(error)) throw error;
      transactionsAvailable = false;
      logger.warn(
        "MongoDB transactions are unavailable; using compare-and-set prediction commit",
      );
    }
  }

  const claimed = await MatchModel.findOneAndUpdate(
    claimFilter,
    { $inc: { predictionRevision: 1 } },
    { new: true },
  );
  if (!claimed) {
    throw new AppError(409, "PREDICTION_LOCKED", "The over has already started");
  }

  let created: Prediction;
  try {
    created = (await PredictionModel.create(predictionDoc)) as Prediction;
  } catch (error) {
    if (isDuplicateKeyError(error)) {
      throw new AppError(
        409,
        "PREDICTION_EXISTS",
        "A prediction already exists for this over",
      );
    }
    throw error;
  }

  const current = await MatchModel.findById(matchId);
  if (!current || !isOverEligible(current, input)) {
    await PredictionModel.deleteOne({
      _id: (created as Prediction & { _id?: unknown })._id,
      status: "open",
    });
    throw new AppError(409, "PREDICTION_LOCKED", "The over has already started");
  }

  return serializePrediction(created);
}

export async function lockPredictionsForOver(
  matchId: string,
  innings: number,
  overIndex: number,
  session?: ClientSession,
): Promise<number> {
  const query = withSession(
    PredictionModel.updateMany(
      { matchId, innings, overIndex, status: "open" },
      { $set: { status: "locked" } },
    ),
    session,
  );
  const result = await query;
  return result.modifiedCount ?? 0;
}

async function recomputeUserMatchScore(
  matchId: string,
  userId: string,
  now: Date,
  session?: ClientSession,
): Promise<void> {
  const scoredQuery = PredictionModel.find({
    matchId,
    userId,
    status: "scored",
  }).select("points");
  const scored = await withSession(scoredQuery, session).lean();

  let totalPoints = 0;
  let correctPredictions = 0;
  let adjacentPredictions = 0;
  for (const prediction of scored) {
    const points = prediction.points ?? 0;
    totalPoints += points;
    if (points === 10) correctPredictions += 1;
    else if (points === 3) adjacentPredictions += 1;
  }

  const update = withSession(
    UserMatchScoreModel.findOneAndUpdate(
      { matchId, userId },
      {
        $set: {
          totalPoints,
          correctPredictions,
          adjacentPredictions,
          predictionCount: scored.length,
          updatedAt: now,
        },
      },
      { upsert: true, new: true, setDefaultsOnInsert: true },
    ),
    session,
  );
  await update;
}

async function applyOverScoring(
  matchId: string,
  innings: number,
  overIndex: number,
  now: Date,
  session?: ClientSession,
): Promise<void> {
  const ballsQuery = BallModel.find({
    matchId,
    innings,
    overIndex,
  }).select("totalRuns");
  const balls = await withSession(ballsQuery, session).lean();
  const actualRuns = balls.reduce(
    (total, ball) => total + (ball.totalRuns ?? 0),
    0,
  );
  const actualBucket = bucketForRuns(actualRuns);

  const predictionsQuery = PredictionModel.find({
    matchId,
    innings,
    overIndex,
    status: { $in: ["locked", "scored"] },
  });
  const predictions = await withSession(predictionsQuery, session).lean();
  const affectedUserIds = new Set<string>();

  for (const prediction of predictions) {
    const userId = String(prediction.userId);
    if (prediction.status === "scored") {
      affectedUserIds.add(userId);
      continue;
    }

    const points = scorePrediction(prediction.bucket, actualRuns);
    const update = withSession(
      PredictionModel.findOneAndUpdate(
        { _id: prediction._id, status: "locked" },
        {
          $set: {
            status: "scored",
            points,
            actualRuns,
            scoredAt: now,
          },
        },
        { new: true },
      ),
      session,
    );
    const scored = await update;
    if (scored || prediction.status === "locked") {
      affectedUserIds.add(userId);
    }
  }

  logger.debug(
    {
      matchId,
      innings,
      overIndex,
      actualRuns,
      actualBucket,
      scoredUsers: affectedUserIds.size,
    },
    "Scored prediction over",
  );

  for (const userId of affectedUserIds) {
    await recomputeUserMatchScore(matchId, userId, now, session);
  }
}

export async function scorePredictionsForOver(
  matchId: string,
  innings: number,
  overIndex: number,
  now: Date = new Date(),
): Promise<void> {
  if (transactionsAvailable !== false) {
    try {
      await runInTransaction(async (session) => {
        await applyOverScoring(matchId, innings, overIndex, now, session);
      });
      transactionsAvailable = true;
      return;
    } catch (error) {
      if (!isTransactionUnsupportedError(error)) throw error;
      transactionsAvailable = false;
      logger.warn(
        "MongoDB transactions are unavailable; using idempotent prediction scoring",
      );
    }
  }

  await applyOverScoring(matchId, innings, overIndex, now);
}

export async function handleCommittedDeliveryForPredictions(
  ball: Pick<
    Ball,
    "matchId" | "innings" | "overIndex" | "deliveryInOver" | "isLegalDelivery"
  >,
  next: Pick<NextMatchState, "legalBallsInOver">,
): Promise<void> {
  if (ball.deliveryInOver === 1) {
    await lockPredictionsForOver(ball.matchId, ball.innings, ball.overIndex);
  }

  if (ball.isLegalDelivery && next.legalBallsInOver === 0) {
    await scorePredictionsForOver(ball.matchId, ball.innings, ball.overIndex);
  }
}
