import type { Ball } from "../models/ball.model.js";

export const WS_PATH = "/ws";

export class WsQueryError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "WsQueryError";
  }
}

export interface BallEventData {
  innings: number;
  over: number;
  overIndex: number;
  deliveryInOver: number;
  batterId: string;
  nonStrikerId: string;
  bowlerId: string;
  batterRuns: number;
  extras: number;
  totalRuns: number;
  extraType: string | null;
  isLegalDelivery: boolean;
  isWicket: boolean;
  wicketType: string | null;
  dismissedPlayerId: string | null;
  generation: number;
  timestamp: string;
}

export interface BallEvent {
  type: "ball";
  seq: number;
  matchId: string;
  data: BallEventData;
}

export interface ChatEventData {
  id: string;
  user: {
    id: string;
    name: string;
  };
  text: string;
  createdAt: string;
}

export interface ChatEvent {
  type: "chat";
  matchId: string;
  data: ChatEventData;
}

export interface CommentaryEventData {
  text: string;
  provider: string;
  createdAt: string;
}

export interface CommentaryEvent {
  type: "commentary";
  matchId: string;
  seq: number;
  data: CommentaryEventData;
}

export interface InningsSummaryEventData {
  matchId: string;
  generation: number;
  innings: number;
  battingTeamName: string;
  bowlingTeamName: string;
  runs: number;
  wickets: number;
  overs: string;
  runRate: number;
  overview: string;
  highlights: [string, string, string];
  provider: string;
  createdAt: string;
}

export interface InningsSummaryEvent {
  type: "innings_summary";
  matchId: string;
  data: InningsSummaryEventData;
}

export interface PresenceEvent {
  type: "presence";
  matchId: string;
  data: {
    viewers: number;
  };
}

export interface ReactionEvent {
  type: "reaction";
  matchId: string;
  data: {
    emoji: string;
    counts: Record<string, number>;
    total: number;
  };
}

export interface LeaderboardEvent {
  type: "leaderboard";
  matchId: string;
  data: {
    leaderboard: Array<{
      rank: number;
      userId: string;
      name: string;
      totalPoints: number;
      correctPredictions: number;
      adjacentPredictions: number;
      predictionCount: number;
      updatedAt: string;
    }>;
  };
}

export type RealtimeEvent =
  | BallEvent
  | ChatEvent
  | CommentaryEvent
  | InningsSummaryEvent
  | PresenceEvent
  | ReactionEvent
  | LeaderboardEvent;

export interface ParsedWsQuery {
  matchId: string;
  since: number;
}

const MATCH_ID_PATTERN = /^[A-Za-z0-9._:-]+$/;

export function parseWsQuery(searchParams: URLSearchParams): ParsedWsQuery {
  const rawMatchId = searchParams.get("matchId");
  const matchId = rawMatchId?.trim() ?? "";
  if (
    matchId.length === 0 ||
    matchId.length > 100 ||
    !MATCH_ID_PATTERN.test(matchId)
  ) {
    throw new WsQueryError("Invalid matchId");
  }

  const sinceValues = searchParams.getAll("since");
  if (sinceValues.length > 1) {
    throw new WsQueryError("since may only be supplied once");
  }

  let since = 0;
  const rawSince = sinceValues[0];
  if (rawSince !== undefined && rawSince !== "") {
    if (!/^\d+$/.test(rawSince)) {
      throw new WsQueryError("since must be a non-negative integer");
    }
    since = Number(rawSince);
    if (!Number.isSafeInteger(since)) {
      throw new WsQueryError("since must be a safe integer");
    }
  }

  return { matchId, since };
}

export function toBallEvent(ball: Ball): BallEvent {
  return {
    type: "ball",
    seq: ball.seq,
    matchId: ball.matchId,
    data: {
      innings: ball.innings,
      over: ball.overIndex,
      overIndex: ball.overIndex,
      deliveryInOver: ball.deliveryInOver,
      batterId: ball.batterId,
      nonStrikerId: ball.nonStrikerId,
      bowlerId: ball.bowlerId,
      batterRuns: ball.batterRuns,
      extras: ball.extras,
      totalRuns: ball.totalRuns,
      extraType: ball.extraType ?? null,
      isLegalDelivery: ball.isLegalDelivery,
      isWicket: ball.isWicket,
      wicketType: ball.wicketType ?? null,
      dismissedPlayerId: ball.dismissedPlayerId ?? null,
      generation: ball.generation,
      timestamp:
        ball.timestamp instanceof Date
          ? ball.timestamp.toISOString()
          : String(ball.timestamp),
    },
  };
}
