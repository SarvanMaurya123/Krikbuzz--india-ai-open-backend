import { BallModel, type Ball } from "../../models/ball.model.js";
import { MatchModel, type MatchDocument } from "../../models/match.model.js";
import { logger } from "../../config/logger.js";
import {
  getMatchPredictionProvider,
  LocalMatchPredictionProvider,
} from "../../providers/ai/prediction.provider.js";
import { AppError } from "../../shared/errors/app-error.js";
import { calculateRunRate } from "../scoring/scoring.js";
import type { CreatePredictionInsightInput } from "./prediction.validation.js";

const RECENT_DELIVERY_LIMIT = 12;
const CACHE_TTL_MS = 20_000;
const MAX_CACHE_ENTRIES = 100;

export interface PredictionInsightResponse {
  bucket: "0-5" | "6-10" | "11+";
  confidence: number;
  reasoning: string;
  expectedRuns?: number;
  probabilities?: { "0-5": number; "6-10": number; "11+": number };
  factors?: string[];
  source: string;
  generatedAt: string;
  basis: {
    phase: "powerplay" | "middle" | "death";
    runRate: number;
    recentPerOverRate: number;
    recentRuns: number;
    recentWickets: number;
    recentBoundaries: number;
    recentDots: number;
    recentDeliveries: number;
    wicketsInHand: number;
    requiredRunRate: number | null;
  };
}

const insightCache = new Map<
  string,
  { expiresAt: number; payload: PredictionInsightResponse }
>();

function pruneCache(now: number): void {
  for (const [key, entry] of insightCache) {
    if (entry.expiresAt <= now) insightCache.delete(key);
  }
  while (insightCache.size > MAX_CACHE_ENTRIES) {
    const oldest = insightCache.keys().next().value as string | undefined;
    if (oldest === undefined) break;
    insightCache.delete(oldest);
  }
}

function matchPhase(over: number, totalOvers: number): "powerplay" | "middle" | "death" {
  if (over < Math.min(6, Math.ceil(totalOvers * 0.3))) return "powerplay";
  if (over >= Math.max(totalOvers - 5, Math.floor(totalOvers * 0.75))) return "death";
  return "middle";
}

function findPlayerName(match: MatchDocument, playerId: string): string {
  for (const team of [match.teams.home, match.teams.away]) {
    const player = team.players.find((candidate) => candidate.id === playerId);
    if (player) return player.name;
  }
  return playerId;
}

function describeDelivery(ball: Ball, match: MatchDocument): string {
  const batter = findPlayerName(match, ball.batterId);
  const bowler = findPlayerName(match, ball.bowlerId);
  if (ball.isWicket) return `${bowler} to ${batter}: wicket`;
  if (ball.extraType) return `${bowler} to ${batter}: ${ball.totalRuns} ${ball.extraType}`;
  return `${bowler} to ${batter}: ${ball.totalRuns} run${ball.totalRuns === 1 ? "" : "s"}`;
}

function validateInsightInput(
  match: MatchDocument | null,
  input: CreatePredictionInsightInput,
): asserts match is MatchDocument {
  if (!match) {
    throw new AppError(404, "MATCH_NOT_FOUND", "Match not found");
  }
  if (match.status !== "live") {
    throw new AppError(
      409,
      "PREDICTION_LOCKED",
      "AI predictions are only available for a live match",
    );
  }
  if (
    match.currentInnings !== input.innings ||
    match.currentOver !== input.over
  ) {
    throw new AppError(
      400,
      "OVER_NOT_OPEN",
      "AI predictions are only available for the upcoming over",
    );
  }
  if (
    match.legalBallsInOver !== 0 ||
    match.scoreboard.deliveriesInOver !== 0
  ) {
    throw new AppError(
      409,
      "PREDICTION_LOCKED",
      "The over has already started",
    );
  }
}

export async function generatePredictionInsight(
  matchId: string,
  input: CreatePredictionInsightInput,
): Promise<PredictionInsightResponse> {
  const match = await MatchModel.findById(matchId);
  validateInsightInput(match, input);

  const cacheKey = `${matchId}:${input.innings}:${input.over}:${match.nextSeq}`;
  const now = Date.now();
  pruneCache(now);
  const cached = insightCache.get(cacheKey);
  if (cached && cached.expiresAt > now) {
    return cached.payload;
  }

  const recent = await BallModel.find({ matchId, innings: input.innings })
    .sort({ seq: -1 })
    .limit(RECENT_DELIVERY_LIMIT)
    .lean();
  const chronological = [...recent].reverse();
  const recentRuns = chronological.reduce((total, ball) => total + ball.totalRuns, 0);
  const recentLegalBalls = chronological.filter((ball) => ball.isLegalDelivery).length;
  const recentWickets = chronological.filter((ball) => ball.isWicket).length;
  const recentBoundaries = chronological.filter(
    (ball) => !ball.extraType && (ball.batterRuns === 4 || ball.batterRuns === 6),
  ).length;
  const recentDots = chronological.filter(
    (ball) => ball.isLegalDelivery && ball.totalRuns === 0 && !ball.isWicket,
  ).length;

  const score = match.scoreboard;
  const runRate = calculateRunRate(score.runs, score.legalBalls);
  const recentPerOverRate =
    recentLegalBalls > 0
      ? Number(((recentRuns / recentLegalBalls) * 6).toFixed(2))
      : Number(runRate.toFixed(2));
  const phase = matchPhase(input.over, match.totalOvers);
  const wicketsInHand = Math.max(0, 10 - score.wickets);

  const remainingBalls = Math.max(0, match.totalOvers * 6 - score.legalBalls);
  const requiredRunRate =
    input.innings === 2 && score.target !== null && remainingBalls > 0
      ? Number((Math.max(0, score.target - score.runs) / (remainingBalls / 6)).toFixed(2))
      : null;

  const strikerStats = score.batters.find((b) => b.playerId === score.strikerId);
  const strikerStrikeRate =
    strikerStats && strikerStats.balls > 0
      ? Number(((strikerStats.runs / strikerStats.balls) * 100).toFixed(1))
      : null;

  const bowlerStats = score.bowlers.find((b) => b.playerId === score.bowlerId);
  const bowlerEconomy =
    bowlerStats && bowlerStats.balls > 0
      ? Number((bowlerStats.runsConceded / (bowlerStats.balls / 6)).toFixed(2))
      : null;

  const context = {
    matchId,
    innings: input.innings,
    over: input.over,
    facts: {
      status: match.status,
      phase,
      battingTeam:
        match.teams.home.id === score.battingTeamId
          ? match.teams.home.name
          : match.teams.away.name,
      bowlingTeam:
        match.teams.home.id === score.bowlingTeamId
          ? match.teams.home.name
          : match.teams.away.name,
      runs: score.runs,
      wickets: score.wickets,
      wicketsInHand,
      legalBalls: score.legalBalls,
      runRate: Number(runRate.toFixed(2)),
      recentPerOverRate,
      requiredRunRate,
      target: score.target,
      striker: findPlayerName(match, score.strikerId),
      strikerStrikeRate,
      bowler: findPlayerName(match, score.bowlerId),
      bowlerEconomy,
      recentRuns,
      recentLegalBalls,
      recentWickets,
      recentBoundaries,
      recentDots,
      recentDeliveries: chronological.length,
      recentSequence: chronological
        .map((ball) => describeDelivery(ball, match))
        .join("; "),
    },
  };

  const provider = getMatchPredictionProvider();
  const localFallback = new LocalMatchPredictionProvider();
  let result;
  let source = provider.name ?? "local";
  try {
    result = await provider.predict(context);
    if (!result.probabilities || result.expectedRuns === undefined || !result.factors) {
      const localDetails = await localFallback.predict(context);
      result = {
        ...localDetails,
        ...result,
        expectedRuns: result.expectedRuns ?? localDetails.expectedRuns,
        probabilities: result.probabilities ?? localDetails.probabilities,
        factors: result.factors ?? localDetails.factors,
      };
    }
  } catch (error) {
    logger.warn(
      {
        errName: error instanceof Error ? error.name : "UnknownError",
        matchId,
        provider: provider.name ?? "custom",
      },
      "AI prediction provider unavailable; using calibrated local forecast",
    );
    result = await localFallback.predict(context);
    source = "local";
  }

  const payload: PredictionInsightResponse = {
    ...result,
    source,
    generatedAt: new Date(now).toISOString(),
    basis: {
      phase,
      runRate: context.facts.runRate,
      recentPerOverRate,
      recentRuns,
      recentWickets,
      recentBoundaries,
      recentDots,
      recentDeliveries: chronological.length,
      wicketsInHand,
      requiredRunRate,
    },
  };

  insightCache.set(cacheKey, { expiresAt: now + CACHE_TTL_MS, payload });
  return payload;
}
