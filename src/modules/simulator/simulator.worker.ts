import type { Ball } from "../../models/ball.model.js";
import { logger } from "../../config/logger.js";
import { MatchModel } from "../../models/match.model.js";
import { publishBallEvent } from "../../realtime/event-publisher.js";
import { createLeaseOwnerId, SimulatorLease } from "./simulator.lease.js";
import {
  advanceMatch,
  createSeededRng,
  seedForDelivery,
  type NextMatchState,
} from "./simulator.engine.js";
import { commitSimulatedDelivery } from "./simulator.service.js";

export interface SimulatorWorkerOptions {
  matchId: string;
  intervalMs: number;
  leaseTtlMs: number;
  ownerId?: string;
  afterCommit?: (ball: Ball, next: NextMatchState) => Promise<void> | void;
}

export class SimulatorWorker {
  private readonly ownerId: string;
  private readonly lease: SimulatorLease;
  private stopped = true;
  private timer?: NodeJS.Timeout;
  private inFlight: Promise<void> | null = null;
  private lastLeaseMissLogAt = 0;

  constructor(private readonly options: SimulatorWorkerOptions) {
    this.ownerId = options.ownerId ?? createLeaseOwnerId();
    this.lease = new SimulatorLease(
      options.matchId,
      this.ownerId,
      options.leaseTtlMs,
    );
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
    try {
      await this.lease.release();
    } catch (error) {
      logger.warn(
        { err: error, matchId: this.options.matchId },
        "Failed to release simulator lease",
      );
    }
  }

  private schedule(delayMs: number): void {
    this.timer = setTimeout(() => {
      this.timer = undefined;
      const startedAt = Date.now();
      this.inFlight = this.tick(startedAt).finally(() => {
        this.inFlight = null;
      });
    }, delayMs);
  }

  private async tick(startedAt: number): Promise<void> {
    if (this.stopped) return;

    try {
      await this.runOnce();
    } catch (error) {
      logger.error(
        { err: error, matchId: this.options.matchId },
        "Simulator tick failed",
      );
    }

    if (this.stopped) return;
    const elapsed = Date.now() - startedAt;
    this.schedule(Math.max(0, this.options.intervalMs - elapsed));
  }

  async runOnce(now: Date = new Date()): Promise<boolean> {
    const hasLease = await this.lease.acquireOrRenew(now);
    if (!hasLease) {
      const currentTime = Date.now();
      if (currentTime - this.lastLeaseMissLogAt > 30_000) {
        this.lastLeaseMissLogAt = currentTime;
        logger.warn(
          { matchId: this.options.matchId },
          "Simulator lease not held; skipping delivery",
        );
      }
      return false;
    }

    const match = await MatchModel.findById(this.options.matchId);
    if (!match) {
      logger.warn(
        { matchId: this.options.matchId },
        "Simulator match not found",
      );
      return false;
    }

    if (!match.simulator.enabled || match.status !== "live") {
      return false;
    }

    const rng = createSeededRng(
      seedForDelivery(
        match._id,
        match.simulator.generation,
        match.nextSeq,
      ),
    );
    const { ball, next } = advanceMatch(match, rng, now);
    const updated = await commitSimulatedDelivery(
      match,
      ball,
      next,
      this.ownerId,
    );

    if (!updated) {
      logger.warn(
        {
          matchId: ball.matchId,
          seq: ball.seq,
          generation: ball.generation,
        },
        "Simulator commit rejected by compare-and-set guard",
      );
      return false;
    }

    publishBallEvent(ball);

    if (this.options.afterCommit) {
      try {
        await this.options.afterCommit(ball, next);
      } catch (error) {
        logger.error(
          {
            err: error,
            matchId: ball.matchId,
            seq: ball.seq,
            generation: ball.generation,
          },
          "Simulator post-commit hook failed",
        );
      }
    }

    logger.info(
      {
        matchId: ball.matchId,
        seq: ball.seq,
        generation: ball.generation,
        innings: ball.innings,
        over: ball.overIndex,
        deliveryInOver: ball.deliveryInOver,
        totalRuns: ball.totalRuns,
        wicket: ball.isWicket,
        score: `${updated.scoreboard.runs}/${updated.scoreboard.wickets}`,
      },
      "Simulator ball committed",
    );
    return true;
  }
}
