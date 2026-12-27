import { WebSocket } from "ws";
import { logger } from "../config/logger.js";
import { BallModel, type Ball } from "../models/ball.model.js";
import { MatchModel } from "../models/match.model.js";
import { matchStream } from "./match-stream.js";
import { toBallEvent, type ChatEvent, type CommentaryEvent } from "./protocol.js";

export const DEFAULT_REPLAY_PAGE_SIZE = 500;
export const DEFAULT_QUEUE_LIMIT = 2000;
export const DEFAULT_MAX_BUFFERED_BYTES = 1024 * 1024;

export const CLOSE_NORMAL = 1000;
export const CLOSE_UNSUPPORTED = 1003;
export const CLOSE_INTERNAL = 1011;
export const CLOSE_RETRY_LATER = 1013;
export const CLOSE_MATCH_NOT_FOUND = 4404;

export interface ReplayCoordinatorOptions {
  pageSize?: number;
  queueLimit?: number;
  maxBufferedBytes?: number;
}

export class ReplayCoordinator {
  private readonly pageSize: number;
  private readonly queueLimit: number;
  private readonly maxBufferedBytes: number;
  private lastSentSeq: number;
  private readonly queue: Ball[] = [];
  private readonly pendingEvents: Array<ChatEvent | CommentaryEvent> = [];
  private replaying = true;
  private pumping = false;
  private disposed = false;
  private unsubscribe?: () => void;

  constructor(
    private readonly socket: WebSocket,
    private readonly matchId: string,
    since: number,
    options: ReplayCoordinatorOptions = {},
  ) {
    this.pageSize = Math.max(1, options.pageSize ?? DEFAULT_REPLAY_PAGE_SIZE);
    this.queueLimit = Math.max(1, options.queueLimit ?? DEFAULT_QUEUE_LIMIT);
    this.maxBufferedBytes = Math.max(
      1,
      options.maxBufferedBytes ?? DEFAULT_MAX_BUFFERED_BYTES,
    );
    this.lastSentSeq = since;
  }

  async start(): Promise<void> {
    if (this.disposed) return;

    // Subscribe before reading the committed high-water mark so nothing
    // committed after the snapshot can be missed.
    this.unsubscribe = matchStream.subscribe(this.matchId, (event) => {
      if (event.type === "ball") {
        this.onLiveBall(event.ball);
      } else {
        this.onLiveNonBallEvent(event.event);
      }
    });

    const match = (await MatchModel.findById(this.matchId)
      .select("nextSeq")
      .lean()) as { nextSeq?: number } | null;
    if (this.disposed) return;
    if (!match) {
      this.close(CLOSE_MATCH_NOT_FOUND, "match_not_found");
      return;
    }

    const highWaterMark = Math.max(0, (match.nextSeq ?? 1) - 1);
    if (highWaterMark > this.lastSentSeq) {
      await this.replayUntil(highWaterMark);
    }
    if (this.disposed) return;

    this.replaying = false;
    await this.pumpQueue();
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.unsubscribe?.();
    this.unsubscribe = undefined;
    this.queue.length = 0;
    this.pendingEvents.length = 0;
  }

  close(code = CLOSE_NORMAL, reason = "closed"): void {
    const shouldCloseSocket = !this.disposed;
    this.dispose();
    if (!shouldCloseSocket) return;

    try {
      if (
        this.socket.readyState === WebSocket.OPEN ||
        this.socket.readyState === WebSocket.CONNECTING
      ) {
        this.socket.close(code, reason);
      }
    } catch (error) {
      logger.debug(
        { err: error, matchId: this.matchId, code },
        "Failed to close WebSocket",
      );
    }
  }

  private async replayUntil(highWaterMark: number): Promise<void> {
    let cursor = this.lastSentSeq;

    while (!this.disposed && cursor < highWaterMark) {
      const page = (await BallModel.find({
        matchId: this.matchId,
        seq: { $gt: cursor, $lte: highWaterMark },
      })
        .sort({ seq: 1 })
        .limit(this.pageSize)
        .lean()) as unknown as Ball[];
      if (this.disposed) return;
      if (page.length === 0) break;

      for (const ball of page) {
        if (this.disposed) return;
        if (ball.seq <= this.lastSentSeq) continue;
        await this.sendBall(ball);
        if (this.disposed) return;
      }

      const lastPageSeq = page[page.length - 1]!.seq;
      cursor = Math.max(cursor, lastPageSeq);
      if (page.length < this.pageSize) break;
    }
  }

  private onLiveBall(ball: Ball): void {
    if (
      this.disposed ||
      ball.matchId !== this.matchId ||
      ball.seq <= this.lastSentSeq
    ) {
      return;
    }

    if (this.queue.length + this.pendingEvents.length >= this.queueLimit) {
      this.close(CLOSE_RETRY_LATER, "buffer_overflow");
      return;
    }
    this.queue.push(ball);

    if (!this.replaying) {
      void this.pumpQueue();
    }
  }

  private onLiveNonBallEvent(event: ChatEvent | CommentaryEvent): void {
    if (this.disposed || event.matchId !== this.matchId) return;

    if (this.queue.length + this.pendingEvents.length >= this.queueLimit) {
      this.close(CLOSE_RETRY_LATER, "buffer_overflow");
      return;
    }
    this.pendingEvents.push(event);

    if (!this.replaying) {
      void this.pumpQueue();
    }
  }

  private async pumpQueue(): Promise<void> {
    if (this.disposed || this.replaying || this.pumping) return;
    this.pumping = true;

    try {
      while (
        !this.disposed &&
        (this.queue.length > 0 || this.pendingEvents.length > 0)
      ) {
        if (this.queue.length > 0) {
          this.queue.sort((a, b) => a.seq - b.seq);
          const ball = this.queue.shift()!;
          if (ball.seq <= this.lastSentSeq) continue;

          if (ball.seq > this.lastSentSeq + 1) {
            await this.recoverGap(ball.seq - 1);
            if (this.disposed) return;
          }

          if (ball.seq <= this.lastSentSeq) continue;
          await this.sendBall(ball);
          continue;
        }

        const event = this.pendingEvents.shift()!;
        await this.sendNonBallEvent(event);
      }
    } catch (error) {
      if (!this.disposed) {
        logger.error(
          { err: error, matchId: this.matchId },
          "WebSocket live delivery failed",
        );
        this.close(CLOSE_INTERNAL, "delivery_failed");
      }
    } finally {
      this.pumping = false;
    }
  }

  private async recoverGap(toSeq: number): Promise<void> {
    while (!this.disposed && this.lastSentSeq < toSeq) {
      const page = (await BallModel.find({
        matchId: this.matchId,
        seq: { $gt: this.lastSentSeq, $lte: toSeq },
      })
        .sort({ seq: 1 })
        .limit(this.pageSize)
        .lean()) as unknown as Ball[];
      if (this.disposed) return;
      if (page.length === 0) return;

      const before = this.lastSentSeq;
      for (const ball of page) {
        if (this.disposed) return;
        if (ball.seq <= this.lastSentSeq) continue;
        await this.sendBall(ball);
      }
      if (this.lastSentSeq <= before) return;
    }
  }

  private async sendBall(ball: Ball): Promise<void> {
    if (
      this.disposed ||
      ball.matchId !== this.matchId ||
      ball.seq <= this.lastSentSeq
    ) {
      return;
    }

    await this.sendRaw(JSON.stringify(toBallEvent(ball)));
    this.lastSentSeq = ball.seq;
  }

  private async sendNonBallEvent(
    event: ChatEvent | CommentaryEvent,
  ): Promise<void> {
    if (this.disposed) return;
    await this.sendRaw(JSON.stringify(event));
  }

  private sendRaw(payload: string): Promise<void> {
    return new Promise((resolve, reject) => {
      if (this.disposed || this.socket.readyState !== WebSocket.OPEN) {
        reject(new Error("WebSocket is not open"));
        return;
      }

      if (this.socket.bufferedAmount > this.maxBufferedBytes) {
        this.close(CLOSE_RETRY_LATER, "client_too_slow");
        reject(new Error("WebSocket backpressure limit exceeded"));
        return;
      }

      this.socket.send(payload, (error?: Error) => {
        if (error) reject(error);
        else resolve();
      });
    });
  }
}
