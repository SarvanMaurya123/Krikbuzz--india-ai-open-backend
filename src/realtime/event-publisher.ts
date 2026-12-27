import type { Ball } from "../models/ball.model.js";
import { claimLocalEvent } from "./event-claims.js";
import { matchStream } from "./match-stream.js";
import type {
  ChatEvent,
  CommentaryEvent,
  InningsSummaryEvent,
  LeaderboardEvent,
  PresenceEvent,
  ReactionEvent,
} from "./protocol.js";

export function publishBallEvent(ball: Ball): void {
  if (!claimLocalEvent(`ball:${ball.matchId}:${ball.seq}`)) return;
  matchStream.publish(ball);
}

export function publishChatEvent(event: ChatEvent): void {
  if (!claimLocalEvent(`chat:${event.data.id}`)) return;
  matchStream.publishChat(event);
}

export function publishCommentaryEvent(event: CommentaryEvent): void {
  if (!claimLocalEvent(`commentary:${event.matchId}:${event.seq}`)) return;
  matchStream.publishCommentary(event);
}

export function publishInningsSummaryEvent(event: InningsSummaryEvent): void {
  if (
    !claimLocalEvent(
      `innings_summary:${event.matchId}:${event.data.generation}:${event.data.innings}`,
    )
  ) {
    return;
  }
  matchStream.publishInningsSummary(event);
}

export function publishPresenceEvent(event: PresenceEvent): void {
  matchStream.publishPresence(event);
}

export function publishReactionEvent(event: ReactionEvent): void {
  matchStream.publishReaction(event);
}

export function publishLeaderboardEvent(event: LeaderboardEvent): void {
  matchStream.publishLeaderboard(event);
}
