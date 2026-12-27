import { logger } from "../config/logger.js";
import type { Ball } from "../models/ball.model.js";
import type { ChatEvent, CommentaryEvent } from "./protocol.js";

export type MatchStreamEvent =
  | { type: "ball"; ball: Ball }
  | { type: "chat"; event: ChatEvent }
  | { type: "commentary"; event: CommentaryEvent };

export type MatchEventListener = (event: MatchStreamEvent) => void;

export class MatchStream {
  private readonly listeners = new Map<string, Set<MatchEventListener>>();

  subscribe(matchId: string, listener: MatchEventListener): () => void {
    let matchListeners = this.listeners.get(matchId);
    if (!matchListeners) {
      matchListeners = new Set();
      this.listeners.set(matchId, matchListeners);
    }
    matchListeners.add(listener);

    return () => {
      const current = this.listeners.get(matchId);
      if (!current) return;
      current.delete(listener);
      if (current.size === 0) {
        this.listeners.delete(matchId);
      }
    };
  }

  publish(ball: Ball): void {
    this.emitEvent(ball.matchId, { type: "ball", ball });
  }

  publishBall(ball: Ball): void {
    this.publish(ball);
  }

  publishChat(event: ChatEvent): void {
    this.emitEvent(event.matchId, { type: "chat", event });
  }

  publishCommentary(event: CommentaryEvent): void {
    this.emitEvent(event.matchId, { type: "commentary", event });
  }

  subscriberCount(matchId: string): number {
    return this.listeners.get(matchId)?.size ?? 0;
  }

  private emitEvent(matchId: string, event: MatchStreamEvent): void {
    const matchListeners = this.listeners.get(matchId);
    if (!matchListeners) return;

    for (const listener of [...matchListeners]) {
      try {
        listener(event);
      } catch (error) {
        const seq = event.type === "ball" ? event.ball.seq : undefined;
        logger.error(
          { err: error, matchId, seq, eventType: event.type },
          "Match stream listener failed",
        );
      }
    }
  }
}

export const matchStream = new MatchStream();
