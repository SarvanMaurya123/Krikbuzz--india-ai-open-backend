import mongoose from "mongoose";
import { AdminAuditLogModel } from "../models/admin-audit-log.model.js";
import { AdminOperationLockModel } from "../models/admin-operation-lock.model.js";
import { BallModel } from "../models/ball.model.js";
import { ChatMessageModel } from "../models/chat-message.model.js";
import { CommentaryJobModel } from "../models/commentary-job.model.js";
import { CommentaryModel } from "../models/commentary.model.js";
import { InningsSummaryModel } from "../models/innings-summary.model.js";
import { UserMatchScoreModel } from "../models/leaderboard.model.js";
import { MatchReactionModel } from "../models/match-reaction.model.js";
import { MatchModel } from "../models/match.model.js";
import { PredictionModel } from "../models/prediction.model.js";
import { RateLimitBucketModel } from "../models/rate-limit.model.js";
import { RefreshTokenModel } from "../models/refresh-token.model.js";
import { UserModel } from "../models/user.model.js";
import { env } from "./env.js";
import { logger } from "./logger.js";

mongoose.connection.on("error", (error) => {
  logger.error({ err: error }, "MongoDB error");
});

export async function connectDatabase(): Promise<void> {
  await mongoose.connect(env.MONGODB_URI, {
    serverSelectionTimeoutMS: 5000,
  });

  await Promise.all([
    UserModel.syncIndexes(),
    RefreshTokenModel.syncIndexes(),
    MatchModel.syncIndexes(),
    BallModel.syncIndexes(),
    PredictionModel.syncIndexes(),
    UserMatchScoreModel.syncIndexes(),
    ChatMessageModel.syncIndexes(),
    RateLimitBucketModel.syncIndexes(),
    CommentaryModel.syncIndexes(),
    CommentaryJobModel.syncIndexes(),
    InningsSummaryModel.syncIndexes(),
    MatchReactionModel.syncIndexes(),
    AdminAuditLogModel.syncIndexes(),
    AdminOperationLockModel.syncIndexes(),
  ]);
  logger.info("MongoDB connected and indexes synced");
}

export async function closeDatabase(): Promise<void> {
  await mongoose.disconnect();
}

export async function runInTransaction<T>(
  work: (session: mongoose.ClientSession) => Promise<T>,
): Promise<T> {
  const session = await mongoose.startSession();
  try {
    let result!: T;
    await session.withTransaction(async () => {
      result = await work(session);
    });
    return result;
  } finally {
    await session.endSession();
  }
}
