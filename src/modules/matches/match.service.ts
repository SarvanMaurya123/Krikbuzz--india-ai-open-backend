import { BallModel, type Ball } from "../../models/ball.model.js";
import {
  MatchModel,
  type Match,
  type MatchDocument,
} from "../../models/match.model.js";
import { AppError } from "../../shared/errors/app-error.js";
import {
  calculateRunRate,
  formatOvers,
} from "../scoring/scoring.js";

const DEFAULT_BALL_LIMIT = 1000;
const MAX_BALL_LIMIT = 5000;

export type SimulatorAction = "start" | "pause" | "resume";

function asPlainMatch(match: MatchDocument | Match): Match {
  const candidate = match as { toObject?: () => Match };
  return typeof candidate.toObject === "function"
    ? candidate.toObject()
    : (match as Match);
}

export function serializeMatch(match: MatchDocument | Match) {
  const plain = asPlainMatch(match);
  const scoreboard = plain.scoreboard;

  return {
    id: plain._id,
    status: plain.status,
    format: plain.format,
    totalOvers: plain.totalOvers,
    teams: [plain.teams.home, plain.teams.away],
    currentInnings: plain.currentInnings,
    currentOver: plain.currentOver,
    legalBallsInOver: plain.legalBallsInOver,
    nextSeq: plain.nextSeq,
    scoreboard: {
      battingTeamId: scoreboard.battingTeamId,
      bowlingTeamId: scoreboard.bowlingTeamId,
      runs: scoreboard.runs,
      wickets: scoreboard.wickets,
      legalBalls: scoreboard.legalBalls,
      overs: formatOvers(scoreboard.legalBalls),
      runRate: calculateRunRate(scoreboard.runs, scoreboard.legalBalls),
      deliveriesInOver: scoreboard.deliveriesInOver,
      extras: scoreboard.extras,
      strikerId: scoreboard.strikerId,
      nonStrikerId: scoreboard.nonStrikerId,
      bowlerId: scoreboard.bowlerId,
      batters: scoreboard.batters,
      bowlers: scoreboard.bowlers,
      target: scoreboard.target,
    },
    innings: plain.innings,
    simulator: {
      enabled: plain.simulator.enabled,
      generation: plain.simulator.generation,
    },
    createdAt: plain.createdAt,
    updatedAt: plain.updatedAt,
  };
}

function serializeBall(ball: Ball & { _id?: unknown }) {
  return {
    id: ball._id === undefined ? undefined : String(ball._id),
    matchId: ball.matchId,
    seq: ball.seq,
    innings: ball.innings,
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
    timestamp: ball.timestamp,
  };
}

export async function listMatches() {
  const matches = await MatchModel.find().sort({ createdAt: 1 });
  return matches.map((match) => serializeMatch(match));
}

export async function getMatchById(matchId: string) {
  const match = await MatchModel.findById(matchId);
  if (!match) {
    throw new AppError(404, "MATCH_NOT_FOUND", "Match not found");
  }
  return serializeMatch(match);
}

export async function getBallsSince(
  matchId: string,
  since: number,
  requestedLimit?: number,
) {
  const exists = await MatchModel.exists({ _id: matchId });
  if (!exists) {
    throw new AppError(404, "MATCH_NOT_FOUND", "Match not found");
  }

  const limit = Math.min(
    Math.max(requestedLimit ?? DEFAULT_BALL_LIMIT, 1),
    MAX_BALL_LIMIT,
  );
  const documents = await BallModel.find({
    matchId,
    seq: { $gt: since },
  })
    .sort({ seq: 1 })
    .limit(limit + 1)
    .lean();

  const hasMore = documents.length > limit;
  const page = hasMore ? documents.slice(0, limit) : documents;
  const balls = page.map((ball) =>
    serializeBall(ball as Ball & { _id?: unknown }),
  );
  const nextSince =
    balls.length > 0 ? balls[balls.length - 1]!.seq : since;

  return { balls, hasMore, nextSince };
}

export async function updateSimulatorAction(
  matchId: string,
  action: SimulatorAction,
) {
  const update: Record<string, unknown> = {};
  const set: Record<string, unknown> = {};

  if (action === "pause") {
    set["simulator.enabled"] = false;
  } else {
    set["simulator.enabled"] = true;
    if (action === "start") {
      set.status = "live";
    }
  }
  update.$set = set;

  if (action === "pause") {
    update.$unset = {
      "simulator.leaseOwner": "",
      "simulator.leaseExpiresAt": "",
    };
  }

  const match = await MatchModel.findByIdAndUpdate(matchId, update, {
    new: true,
  });
  if (!match) {
    throw new AppError(404, "MATCH_NOT_FOUND", "Match not found");
  }
  return serializeMatch(match);
}
