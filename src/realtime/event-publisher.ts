import type { Ball } from "../models/ball.model.js";
import { claimLocalEvent } from "./event-claims.js";
import { matchStream } from "./match-stream.js";
import type { ChatEvent, CommentaryEvent } from "./protocol.js";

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
