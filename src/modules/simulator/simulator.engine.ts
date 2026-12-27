import type { Ball, ExtraType } from "../../models/ball.model.js";
import type {
  InningsSummary,
  Match,
  Scoreboard,
  Team,
} from "../../models/match.model.js";
import {
  applyDelivery,
  createScoreboard,
  pickNextBowler,
  type ScoringDelivery,
} from "../scoring/scoring.js";

export type Rng = () => number;

export interface MatchSnapshot {
  _id: string;
  status: Match["status"];
  totalOvers: number;
  teams: Match["teams"];
  currentInnings: number;
  nextSeq: number;
  scoreboard: Scoreboard;
  innings: InningsSummary[];
  simulator: {
    generation: number;
  };
}

export interface NextMatchState {
  status: Match["status"];
  currentInnings: number;
  currentOver: number;
  legalBallsInOver: number;
  nextSeq: number;
  scoreboard: Scoreboard;
  innings: InningsSummary[];
  generation: number;
}

export interface SimulatedDelivery {
  ball: Ball;
  next: NextMatchState;
}

interface DeliveryOutcome {
  batterRuns: number;
  extras: number;
  extraType: ExtraType | null;
  isLegalDelivery: boolean;
  isWicket: boolean;
  wicketType: string | null;
}

const MAX_WICKETS = 10;

export function createSeededRng(seed: number): Rng {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let value = state;
    value = Math.imul(value ^ (value >>> 15), value | 1);
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
  };
}

export function seedForDelivery(
  matchId: string,
  generation: number,
  seq: number,
): number {
  let hash = 2166136261;
  for (let index = 0; index < matchId.length; index += 1) {
    hash ^= matchId.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  hash ^= generation;
  hash = Math.imul(hash, 16777619);
  hash ^= seq;
  hash = Math.imul(hash, 16777619);
  return hash >>> 0;
}

export function selectOutcome(rng: Rng): DeliveryOutcome {
  const roll = rng();

  if (roll < 0.3) {
    return { batterRuns: 0, extras: 0, extraType: null, isLegalDelivery: true, isWicket: false, wicketType: null };
  }
  if (roll < 0.52) {
    return { batterRuns: 1, extras: 0, extraType: null, isLegalDelivery: true, isWicket: false, wicketType: null };
  }
  if (roll < 0.62) {
    return { batterRuns: 2, extras: 0, extraType: null, isLegalDelivery: true, isWicket: false, wicketType: null };
  }
  if (roll < 0.65) {
    return { batterRuns: 3, extras: 0, extraType: null, isLegalDelivery: true, isWicket: false, wicketType: null };
  }
  if (roll < 0.79) {
    return { batterRuns: 4, extras: 0, extraType: null, isLegalDelivery: true, isWicket: false, wicketType: null };
  }
  if (roll < 0.87) {
    return { batterRuns: 6, extras: 0, extraType: null, isLegalDelivery: true, isWicket: false, wicketType: null };
  }
  if (roll < 0.905) {
    return { batterRuns: 0, extras: 1, extraType: "wide", isLegalDelivery: false, isWicket: false, wicketType: null };
  }
  if (roll < 0.93) {
    const batterRuns = rng() < 0.7 ? 0 : 1;
    return { batterRuns, extras: 1, extraType: "no_ball", isLegalDelivery: false, isWicket: false, wicketType: null };
  }
  if (roll < 0.945) {
    return { batterRuns: 0, extras: 1, extraType: "bye", isLegalDelivery: true, isWicket: false, wicketType: null };
  }
  if (roll < 0.96) {
    return { batterRuns: 0, extras: 1, extraType: "leg_bye", isLegalDelivery: true, isWicket: false, wicketType: null };
  }

  const wicketRoll = rng();
  const wicketType =
    wicketRoll < 0.35
      ? "bowled"
      : wicketRoll < 0.75
        ? "caught"
        : wicketRoll < 0.9
          ? "lbw"
          : "stumped";
  return {
    batterRuns: 0,
    extras: 0,
    extraType: null,
    isLegalDelivery: true,
    isWicket: true,
    wicketType,
  };
}

function toPlain<T>(value: T): T {
  const candidate = value as unknown as { toObject?: () => T };
  if (candidate && typeof candidate.toObject === "function") {
    return candidate.toObject();
  }
  return value;
}

function normalizeSnapshot(match: MatchSnapshot): MatchSnapshot {
  const plain = toPlain(match);
  return {
    ...plain,
    teams: {
      home: toPlain(plain.teams.home),
      away: toPlain(plain.teams.away),
    },
    scoreboard: toPlain(plain.scoreboard),
    innings: plain.innings.map((summary) => toPlain(summary)),
  };
}

function resolveTeams(match: MatchSnapshot): {
  battingTeam: Team;
  bowlingTeam: Team;
} {
  if (match.scoreboard.battingTeamId === match.teams.home.id) {
    return { battingTeam: match.teams.home, bowlingTeam: match.teams.away };
  }
  return { battingTeam: match.teams.away, bowlingTeam: match.teams.home };
}

function pickNextBatter(
  battingTeam: Team,
  scoreboard: Scoreboard,
): string | undefined {
  const knownBatters = new Set(scoreboard.batters.map((batter) => batter.playerId));
  return battingTeam.players.find((player) => !knownBatters.has(player.id))?.id;
}

function upsertInningsSummary(
  summaries: InningsSummary[],
  summary: InningsSummary,
): InningsSummary[] {
  return [
    ...summaries.filter((entry) => entry.innings !== summary.innings),
    summary,
  ].sort((left, right) => left.innings - right.innings);
}

function isInningsComplete(
  match: MatchSnapshot,
  scoreboard: Scoreboard,
): boolean {
  const oversComplete = scoreboard.legalBalls >= match.totalOvers * 6;
  const allOut = scoreboard.wickets >= MAX_WICKETS;
  const targetChased =
    match.currentInnings === 2 &&
    scoreboard.target !== null &&
    scoreboard.runs >= scoreboard.target;
  return oversComplete || allOut || targetChased;
}

export function advanceMatch(
  matchInput: MatchSnapshot,
  rng: Rng,
  now: Date = new Date(),
): SimulatedDelivery {
  const match = normalizeSnapshot(matchInput);
  const { battingTeam, bowlingTeam } = resolveTeams(match);
  const scoreboard = match.scoreboard;
  const overIndex = Math.floor(scoreboard.legalBalls / 6);
  const deliveryInOver = scoreboard.deliveriesInOver + 1;
  const outcome = selectOutcome(rng);

  const nextBatterId = outcome.isWicket
    ? pickNextBatter(battingTeam, scoreboard)
    : undefined;
  const overWillComplete =
    outcome.isLegalDelivery && (scoreboard.legalBalls + 1) % 6 === 0;
  const nextBowlerId = overWillComplete
    ? pickNextBowler(bowlingTeam, overIndex + 1, scoreboard.bowlerId)
    : undefined;

  const delivery: ScoringDelivery = {
    batterId: scoreboard.strikerId,
    nonStrikerId: scoreboard.nonStrikerId,
    bowlerId: scoreboard.bowlerId,
    batterRuns: outcome.batterRuns,
    extras: outcome.extras,
    totalRuns: outcome.batterRuns + outcome.extras,
    extraType: outcome.extraType,
    isLegalDelivery: outcome.isLegalDelivery,
    isWicket: outcome.isWicket,
    wicketType: outcome.wicketType,
    dismissedPlayerId: outcome.isWicket ? scoreboard.strikerId : null,
  };

  const updatedScoreboard = applyDelivery(scoreboard, delivery, {
    nextBatterId,
    nextBowlerId,
  });

  const ball: Ball = {
    matchId: match._id,
    seq: match.nextSeq,
    innings: match.currentInnings,
    overIndex,
    deliveryInOver,
    batterId: delivery.batterId,
    nonStrikerId: delivery.nonStrikerId,
    bowlerId: delivery.bowlerId,
    batterRuns: delivery.batterRuns,
    extras: delivery.extras,
    totalRuns: delivery.totalRuns,
    extraType: delivery.extraType,
    isLegalDelivery: delivery.isLegalDelivery,
    isWicket: delivery.isWicket,
    wicketType: delivery.wicketType,
    dismissedPlayerId: delivery.dismissedPlayerId,
    generation: match.simulator.generation,
    timestamp: now,
  };

  const next: NextMatchState = {
    status: match.status,
    currentInnings: match.currentInnings,
    currentOver: Math.floor(updatedScoreboard.legalBalls / 6),
    legalBallsInOver: updatedScoreboard.legalBalls % 6,
    nextSeq: match.nextSeq + 1,
    scoreboard: updatedScoreboard,
    innings: match.innings,
    generation: match.simulator.generation,
  };

  if (isInningsComplete(match, updatedScoreboard)) {
    const completedSummary: InningsSummary = {
      innings: match.currentInnings,
      battingTeamId: updatedScoreboard.battingTeamId,
      bowlingTeamId: updatedScoreboard.bowlingTeamId,
      runs: updatedScoreboard.runs,
      wickets: updatedScoreboard.wickets,
      legalBalls: updatedScoreboard.legalBalls,
      completed: true,
    };

    if (match.currentInnings === 1) {
      const secondInningsScoreboard = createScoreboard(
        bowlingTeam,
        battingTeam,
      );
      secondInningsScoreboard.target = updatedScoreboard.runs + 1;

      next.status = "live";
      next.currentInnings = 2;
      next.currentOver = 0;
      next.legalBallsInOver = 0;
      next.scoreboard = secondInningsScoreboard;
      next.innings = upsertInningsSummary(match.innings, completedSummary);
    } else {
      next.status = "live";
      next.currentInnings = 1;
      next.currentOver = 0;
      next.legalBallsInOver = 0;
      next.scoreboard = createScoreboard(match.teams.home, match.teams.away);
      next.innings = [];
      next.generation = match.simulator.generation + 1;
    }
  }

  return { ball, next };
}
