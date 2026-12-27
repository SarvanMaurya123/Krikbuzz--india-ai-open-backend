import { describe, expect, it } from "vitest";
import { AdminAuditLogModel } from "../models/admin-audit-log.model";
import { AdminOperationLockModel } from "../models/admin-operation-lock.model";
import { BallModel } from "../models/ball.model";
import { ChatMessageModel } from "../models/chat-message.model";
import { CommentaryJobModel } from "../models/commentary-job.model";
import { CommentaryModel } from "../models/commentary.model";
import { InningsSummaryModel } from "../models/innings-summary.model";
import { UserMatchScoreModel } from "../models/leaderboard.model";
import { MatchModel } from "../models/match.model";
import { PredictionModel } from "../models/prediction.model";
import { RateLimitBucketModel } from "../models/rate-limit.model";
import { RefreshTokenModel } from "../models/refresh-token.model";
import { UserModel } from "../models/user.model";

describe("database indexes", () => {
  it("defines indexes for users", () => {
    expect(UserModel.schema.indexes()).toEqual(
      expect.arrayContaining([
        [{ email: 1 }, expect.objectContaining({ unique: true })],
        [{ status: 1 }, expect.any(Object)],
        [{ role: 1 }, expect.any(Object)],
      ]),
    );
  });

  it("defines indexes for refresh tokens", () => {
    expect(RefreshTokenModel.schema.indexes()).toEqual(
      expect.arrayContaining([
        [{ tokenHash: 1 }, expect.objectContaining({ unique: true })],
        [{ userId: 1 }, expect.any(Object)],
        [{ expiresAt: 1 }, expect.objectContaining({ expireAfterSeconds: 0 })],
      ]),
    );
  });

  it("defines indexes for matches", () => {
    expect(MatchModel.schema.indexes()).toEqual(
      expect.arrayContaining([
        [{ status: 1 }, expect.any(Object)],
        [{ "simulator.enabled": 1 }, expect.any(Object)],
      ]),
    );
  });

  it("defines indexes for balls", () => {
    expect(BallModel.schema.indexes()).toEqual(
      expect.arrayContaining([
        [{ matchId: 1, seq: 1 }, expect.objectContaining({ unique: true })],
        [{ matchId: 1, innings: 1, overIndex: 1, seq: 1 }, expect.any(Object)],
        [{ matchId: 1, batterId: 1 }, expect.any(Object)],
        [{ matchId: 1, bowlerId: 1 }, expect.any(Object)],
      ]),
    );
  });

  it("defines indexes for predictions and leaderboard aggregates", () => {
    expect(PredictionModel.schema.indexes()).toEqual(
      expect.arrayContaining([
        [
          { matchId: 1, innings: 1, overIndex: 1, userId: 1 },
          expect.objectContaining({ unique: true }),
        ],
        [
          { matchId: 1, innings: 1, overIndex: 1, status: 1 },
          expect.any(Object),
        ],
      ]),
    );
    expect(UserMatchScoreModel.schema.indexes()).toEqual(
      expect.arrayContaining([
        [{ matchId: 1, userId: 1 }, expect.objectContaining({ unique: true })],
        [
          { matchId: 1, totalPoints: -1, correctPredictions: -1, userId: 1 },
          expect.any(Object),
        ],
      ]),
    );
  });

  it("defines indexes for chat messages and rate-limit buckets", () => {
    expect(ChatMessageModel.schema.indexes()).toEqual(
      expect.arrayContaining([
        [{ matchId: 1, createdAt: -1 }, expect.any(Object)],
      ]),
    );
    expect(RateLimitBucketModel.schema.indexes()).toEqual(
      expect.arrayContaining([
        [{ key: 1 }, expect.objectContaining({ unique: true })],
        [{ expiresAt: 1 }, expect.objectContaining({ expireAfterSeconds: 0 })],
      ]),
    );
  });

  it("defines indexes for commentary results and durable commentary jobs", () => {
    expect(CommentaryModel.schema.indexes()).toEqual(
      expect.arrayContaining([
        [{ matchId: 1, seq: 1 }, expect.objectContaining({ unique: true })],
      ]),
    );
    expect(CommentaryJobModel.schema.indexes()).toEqual(
      expect.arrayContaining([
        [{ matchId: 1, seq: 1 }, expect.objectContaining({ unique: true })],
        [{ status: 1, nextAttemptAt: 1 }, expect.any(Object)],
        [{ status: 1, lockedUntil: 1 }, expect.any(Object)],
      ]),
    );
  });

  it("defines indexes for admin audit logs and operation locks", () => {
    expect(AdminAuditLogModel.schema.indexes()).toEqual(
      expect.arrayContaining([
        [{ targetUserId: 1, createdAt: -1 }, expect.any(Object)],
        [{ actorId: 1, createdAt: -1 }, expect.any(Object)],
        [{ createdAt: -1, _id: -1 }, expect.any(Object)],
      ]),
    );
    expect(AdminOperationLockModel.schema.indexes()).toEqual(
      expect.arrayContaining([
        [{ expiresAt: 1 }, expect.objectContaining({ expireAfterSeconds: 0 })],
      ]),
    );
    expect(InningsSummaryModel.schema.indexes()).toEqual(
      expect.arrayContaining([
        [
          { matchId: 1, generation: 1, innings: 1 },
          expect.objectContaining({ unique: true }),
        ],
      ]),
    );
  });

  it("does not define duplicate index keys", () => {
    for (const model of [
      UserModel,
      RefreshTokenModel,
      MatchModel,
      BallModel,
      PredictionModel,
      UserMatchScoreModel,
      ChatMessageModel,
      RateLimitBucketModel,
      CommentaryModel,
      CommentaryJobModel,
      InningsSummaryModel,
      AdminAuditLogModel,
      AdminOperationLockModel,
    ]) {
      const keys = model.schema.indexes().map(([fields]) => JSON.stringify(fields));
      expect(new Set(keys).size).toBe(keys.length);
    }
  });
});
