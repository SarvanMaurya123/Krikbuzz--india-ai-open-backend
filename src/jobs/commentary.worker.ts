import { randomUUID } from "node:crypto";
import { env } from "../config/env.js";
import { logger } from "../config/logger.js";
import { BallModel, type Ball } from "../models/ball.model.js";
import {
  CommentaryJobModel,
  type CommentaryJob,
} from "../models/commentary-job.model.js";
import { CommentaryModel } from "../models/commentary.model.js";
import { MatchModel, type Match } from "../models/match.model.js";
import { getCommentaryProvider } from "../providers/ai/commentary.provider.js";
import {
  CommentaryGenerationError,
  type BallCommentaryInput,
  type CommentaryProvider,
} from "../providers/ai/ai-provider.js";
import { publishCommentaryEvent } from "../realtime/event-publisher.js";
import type { CommentaryEvent } from "../realtime/protocol.js";
import { AppError } from "../shared/errors/app-error.js";

export interface CommentaryWorkerOptions {
  ownerId?: string;
  pollMs?: number;
  leaseMs?: number;
  retryBaseMs?: number;
  retryMaxMs?: number;
  maxAttempts?: number;
  batchSize?: number;
  provider?: CommentaryProvider;
}

export interface CommentaryWorkerHandle {
  stop: () => Promise<void>;
}

const MAX_COMMENTARY_LENGTH = 280;
const DEFAULT_BATCH_SIZE = 10;

type LeanCommentaryJob = CommentaryJob & { _id?: unknown };

interface PersistedCommentary {
  text: string;
  provider: string;
  createdAt: Date;
}

function isDuplicateKeyError(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    (error as { code?: unknown }).code === 11000
  );
}

async function leanResult<T>(query: unknown): Promise<T | null> {
  if (
    typeof query === "object" &&
    query !== null &&
    "lean" in query &&
    typeof (query as { lean?: unknown }).lean === "function"
  ) {
    return (query as { lean: () => Promise<T | null> }).lean();
  }
  return (await query) as T | null;
}

function lockFilter(
  job: LeanCommentaryJob,
  ownerId: string,
): Record<string, unknown> {
  const filter: Record<string, unknown> = {
    matchId: job.matchId,
    seq: job.seq,
    status: "processing",
    lockedBy: ownerId,
  };
  if (job._id !== undefined) filter._id = job._id;
  return filter;
}

function attemptsFor(job: LeanCommentaryJob): number {
  return typeof job.attempts === "number" ? job.attempts : 1;
}

function maxAttemptsFor(job: LeanCommentaryJob, fallback: number): number {
  return typeof job.maxAttempts === "number" && job.maxAttempts > 0
    ? job.maxAttempts
    : fallback;
}

function providerLabel(provider: CommentaryProvider): string {
  if (typeof provider.name === "string" && provider.name.trim()) {
    return provider.name.trim();
  }
  const constructorName = provider.constructor?.name ?? "";
  if (/Gemini/i.test(constructorName)) return "gemini";
  if (/Local/i.test(constructorName)) return "local";
  return "custom";
}

function buildPlayerNames(match: Match | null): Map<string, string> {
  const names = new Map<string, string>();
  if (!match?.teams) return names;
  for (const team of [match.teams.home, match.teams.away]) {
    for (const player of team?.players ?? []) {
      names.set(player.id, player.name);
    }
  }
  return names;
}

function buildCommentaryInput(
  ball: Ball,
  match: Match | null,
): BallCommentaryInput {
  const names = buildPlayerNames(match);
  return {
    matchId: ball.matchId,
    seq: ball.seq,
    innings: ball.innings,
    over: ball.overIndex,
    deliveryInOver: ball.deliveryInOver,
    totalRuns: ball.totalRuns,
    batterId: ball.batterId,
    nonStrikerId: ball.nonStrikerId,
    bowlerId: ball.bowlerId,
    batterName: names.get(ball.batterId) ?? ball.batterId,
    bowlerName: names.get(ball.bowlerId) ?? ball.bowlerId,
    batterRuns: ball.batterRuns,
    extras: ball.extras,
    extraType: ball.extraType ?? null,
    isLegalDelivery: ball.isLegalDelivery,
    isWicket: ball.isWicket,
    wicketType: ball.wicketType ?? null,
    dismissedPlayerName: ball.dismissedPlayerId
      ? (names.get(ball.dismissedPlayerId) ?? ball.dismissedPlayerId)
      : null,
  };
}

function normalizeCommentaryText(raw: unknown): string {
  if (typeof raw !== "string") {
    throw new CommentaryGenerationError(
      "Commentary provider returned invalid output",
      true,
      "COMMENTARY_INVALID_OUTPUT",
    );
  }
  const normalized = raw.replace(/\s+/g, " ").trim();
  if (
    normalized.length === 0 ||
    normalized.length > MAX_COMMENTARY_LENGTH
  ) {
    throw new CommentaryGenerationError(
      "Commentary provider returned invalid output",
      true,
      "COMMENTARY_INVALID_OUTPUT",
    );
  }
  return normalized;
}

export async function enqueueBallCommentary(
  ball: Pick<Ball, "matchId" | "seq">,
  now: Date = new Date(),
): Promise<void> {
  try {
    await CommentaryJobModel.updateOne(
      { matchId: ball.matchId, seq: ball.seq },
      {
        $setOnInsert: {
          matchId: ball.matchId,
          seq: ball.seq,
          status: "queued",
          attempts: 0,
          maxAttempts: env.AI_COMMENTARY_MAX_ATTEMPTS,
          nextAttemptAt: now,
          lockedBy: null,
          lockedUntil: null,
          lastErrorCode: null,
        },
      },
      { upsert: true },
    );
  } catch (error) {
    if (isDuplicateKeyError(error)) return;
    throw error;
  }
}

export async function reprocessFailedCommentary(
  matchId: string,
  seq: number,
  now: Date = new Date(),
): Promise<void> {
  const reset = await CommentaryJobModel.findOneAndUpdate(
    { matchId, seq, status: "failed" },
    {
      $set: {
        status: "queued",
        attempts: 0,
        nextAttemptAt: now,
        lockedBy: null,
        lockedUntil: null,
        lastErrorCode: null,
      },
    },
    { new: true },
  );
  if (reset) return;

  const exists = await CommentaryJobModel.exists({ matchId, seq });
  if (!exists) {
    throw new AppError(404, "COMMENTARY_NOT_FOUND", "Commentary job not found");
  }
  throw new AppError(
    409,
    "COMMENTARY_NOT_FAILED",
    "Only terminally failed commentary can be reprocessed",
  );
}

export class CommentaryWorker {
  private readonly ownerId: string;
  private readonly pollMs: number;
  private readonly leaseMs: number;
  private readonly retryBaseMs: number;
  private readonly retryMaxMs: number;
  private readonly maxAttempts: number;
  private readonly batchSize: number;
  private stopped = true;
  private timer?: NodeJS.Timeout;
  private inFlight: Promise<void> | null = null;

  constructor(private readonly options: CommentaryWorkerOptions = {}) {
    this.ownerId = options.ownerId ?? `commentary-${randomUUID()}`;
    this.pollMs = options.pollMs ?? env.AI_COMMENTARY_POLL_MS;
    this.leaseMs = options.leaseMs ?? env.AI_COMMENTARY_LEASE_MS;
    this.retryBaseMs =
      options.retryBaseMs ?? env.AI_COMMENTARY_RETRY_BASE_MS;
    this.retryMaxMs = options.retryMaxMs ?? env.AI_COMMENTARY_RETRY_MAX_MS;
    this.maxAttempts =
      options.maxAttempts ?? env.AI_COMMENTARY_MAX_ATTEMPTS;
    this.batchSize = options.batchSize ?? DEFAULT_BATCH_SIZE;
  }

  start(): void {
    if (!this.stopped) return;
    this.stopped = false;
    this.schedule(0);
  }

  async stop(): Promise<void> {
    this.stopped = true;
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = undefined;
    }
    if (this.inFlight) {
      await this.inFlight;
    }
  }

  private schedule(delayMs: number): void {
    this.timer = setTimeout(() => {
      this.timer = undefined;
      this.inFlight = this.tick().finally(() => {
        this.inFlight = null;
      });
    }, delayMs);
  }

  private async tick(): Promise<void> {
    if (this.stopped) return;
    try {
      await this.runOnce();
    } catch (error) {
      logger.error({ err: error }, "Commentary worker tick failed");
    }
    if (!this.stopped) {
      this.schedule(this.pollMs);
    }
  }

  async runOnce(now: Date = new Date()): Promise<number> {
    let processed = 0;
    while (processed < this.batchSize) {
      const job = await this.claimNext(now);
      if (!job) break;
      await this.processClaimedJob(job, now);
      processed += 1;
    }
    return processed;
  }

  private async claimNext(now: Date): Promise<LeanCommentaryJob | null> {
    const lockedUntil = new Date(now.getTime() + this.leaseMs);
    const query = CommentaryJobModel.findOneAndUpdate(
      {
        $or: [
          { status: "queued", nextAttemptAt: { $lte: now } },
          { status: "processing", lockedUntil: { $lte: now } },
        ],
      },
      {
        $set: {
          status: "processing",
          lockedBy: this.ownerId,
          lockedUntil,
        },
        $inc: { attempts: 1 },
      },
      { new: true, sort: { nextAttemptAt: 1, createdAt: 1 } },
    );
    return leanResult<LeanCommentaryJob>(query);
  }

  private async processClaimedJob(
    job: LeanCommentaryJob,
    now: Date,
  ): Promise<void> {
    const startedAt = Date.now();
    const attempts = attemptsFor(job);
    const maxAttempts = maxAttemptsFor(job, this.maxAttempts);

    if (attempts > maxAttempts) {
      await this.markTerminalFailure(job, "COMMENTARY_ATTEMPTS_EXHAUSTED", now);
      return;
    }

    let ball: Ball | null;
    let match: Match | null;
    try {
      ball = await leanResult<Ball>(
        BallModel.findOne({ matchId: job.matchId, seq: job.seq }),
      );
      if (!ball) {
        await this.markTerminalFailure(job, "BALL_NOT_FOUND", now);
        return;
      }
      match = await leanResult<Match>(MatchModel.findById(job.matchId));
    } catch (error) {
      await this.handleFailure(job, error, now);
      return;
    }

    const provider = this.options.provider ?? getCommentaryProvider();
    const providerName = providerLabel(provider);

    let text: string;
    try {
      const raw = await provider.generateBallCommentary(
        buildCommentaryInput(ball, match),
      );
      text = normalizeCommentaryText(raw);
    } catch (error) {
      await this.handleFailure(job, error, now);
      logger.warn(
        {
          errName: error instanceof Error ? error.name : "UnknownError",
          matchId: job.matchId,
          seq: job.seq,
          provider: providerName,
          attempt: attempts,
          maxAttempts,
          latencyMs: Date.now() - startedAt,
        },
        "Ball commentary generation failed",
      );
      return;
    }

    try {
      const persisted = await this.persistCompletedCommentary(
        job,
        text,
        providerName,
        now,
      );
      const transitioned = await leanResult<LeanCommentaryJob>(
        CommentaryJobModel.findOneAndUpdate(
          lockFilter(job, this.ownerId),
          {
            $set: {
              status: "completed",
              lockedBy: null,
              lockedUntil: null,
              lastErrorCode: null,
            },
          },
          { new: true },
        ),
      );

      if (transitioned) {
        const event: CommentaryEvent = {
          type: "commentary",
          matchId: job.matchId,
          seq: job.seq,
          data: {
            text: persisted.text,
            provider: persisted.provider,
            createdAt: persisted.createdAt.toISOString(),
          },
        };
        publishCommentaryEvent(event);
      }

      logger.info(
        {
          matchId: job.matchId,
          seq: job.seq,
          provider: providerName,
          attempt: attempts,
          latencyMs: Date.now() - startedAt,
        },
        "Ball commentary generated",
      );
    } catch (error) {
      await this.handleFailure(job, error, now);
    }
  }

  private async persistCompletedCommentary(
    job: LeanCommentaryJob,
    text: string,
    provider: string,
    now: Date,
  ): Promise<PersistedCommentary> {
    try {
      await CommentaryModel.create({
        matchId: job.matchId,
        seq: job.seq,
        text,
        provider,
        status: "completed",
        createdAt: now,
      });
      return { text, provider, createdAt: now };
    } catch (error) {
      if (!isDuplicateKeyError(error)) throw error;
    }

    const existing = await leanResult<{
      status?: string;
      text?: string;
      provider?: string;
      createdAt?: Date | string;
    }>(CommentaryModel.findOne({ matchId: job.matchId, seq: job.seq }));
    if (existing?.status === "failed") {
      await CommentaryModel.updateOne(
        { matchId: job.matchId, seq: job.seq, status: "failed" },
        {
          $set: {
            text,
            provider,
            status: "completed",
            createdAt: now,
          },
        },
      );
      return { text, provider, createdAt: now };
    }
    if (existing?.status === "completed") {
      const storedAt =
        existing.createdAt instanceof Date
          ? existing.createdAt
          : typeof existing.createdAt === "string"
            ? new Date(existing.createdAt)
            : now;
      return {
        text:
          typeof existing.text === "string" && existing.text.trim()
            ? existing.text
            : text,
        provider:
          typeof existing.provider === "string" && existing.provider.trim()
            ? existing.provider
            : provider,
        createdAt: Number.isNaN(storedAt.getTime()) ? now : storedAt,
      };
    }
    throw new Error("Commentary record unavailable after unique-key conflict");
  }

  private async ensureFailedCommentary(
    job: LeanCommentaryJob,
    now: Date,
  ): Promise<void> {
    try {
      await CommentaryModel.updateOne(
        { matchId: job.matchId, seq: job.seq },
        {
          $setOnInsert: {
            matchId: job.matchId,
            seq: job.seq,
            text: "",
            provider: "unavailable",
            status: "failed",
            createdAt: now,
          },
        },
        { upsert: true },
      );
    } catch (error) {
      if (!isDuplicateKeyError(error)) throw error;
    }
  }

  private async handleFailure(
    job: LeanCommentaryJob,
    error: unknown,
    now: Date,
  ): Promise<void> {
    const attempts = attemptsFor(job);
    const maxAttempts = maxAttemptsFor(job, this.maxAttempts);
    const retryable =
      !(error instanceof CommentaryGenerationError) || error.retryable;
    const errorCode =
      error instanceof CommentaryGenerationError
        ? error.errorCode
        : "COMMENTARY_PROVIDER_ERROR";

    if (retryable && attempts < maxAttempts) {
      const delay = Math.min(
        this.retryMaxMs,
        this.retryBaseMs * 2 ** Math.max(0, attempts - 1),
      );
      const nextAttemptAt = new Date(now.getTime() + delay);
      await CommentaryJobModel.findOneAndUpdate(
        lockFilter(job, this.ownerId),
        {
          $set: {
            status: "queued",
            nextAttemptAt,
            lockedBy: null,
            lockedUntil: null,
            lastErrorCode: errorCode,
          },
        },
        { new: true },
      );
      logger.warn(
        {
          matchId: job.matchId,
          seq: job.seq,
          attempt: attempts,
          maxAttempts,
          errorCode,
          retryInMs: delay,
        },
        "Ball commentary scheduled for retry",
      );
      return;
    }

    await this.markTerminalFailure(job, errorCode, now);
  }

  private async markTerminalFailure(
    job: LeanCommentaryJob,
    errorCode: string,
    now: Date,
  ): Promise<void> {
    const updated = await leanResult<LeanCommentaryJob>(
      CommentaryJobModel.findOneAndUpdate(
        lockFilter(job, this.ownerId),
        {
          $set: {
            status: "failed",
            lockedBy: null,
            lockedUntil: null,
            lastErrorCode: errorCode,
          },
        },
        { new: true },
      ),
    );
    if (!updated) return;

    await this.ensureFailedCommentary(job, now);
    logger.warn(
      {
        matchId: job.matchId,
        seq: job.seq,
        attempt: attemptsFor(job),
        errorCode,
      },
      "Ball commentary marked as terminally failed",
    );
  }
}

export function startCommentaryWorker(
  options: CommentaryWorkerOptions = {},
): CommentaryWorkerHandle {
  const worker = new CommentaryWorker(options);
  worker.start();
  logger.info(
    { pollMs: options.pollMs ?? env.AI_COMMENTARY_POLL_MS },
    "Commentary worker started",
  );
  return { stop: () => worker.stop() };
}
