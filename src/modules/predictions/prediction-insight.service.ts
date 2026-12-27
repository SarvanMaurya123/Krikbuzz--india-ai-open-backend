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
) {
  const match = await MatchModel.findById(matchId);
  validateInsightInput(match, input);

  const recent = await BallModel.find({ matchId, innings: input.innings })
    .sort({ seq: -1 })
    .limit(RECENT_DELIVERY_LIMIT)
    .lean();
  const chronological = [...recent].reverse();
  const recentRuns = chronological.reduce(
    (total, ball) => total + ball.totalRuns,
    0,
  );
  const recentWickets = chronological.filter((ball) => ball.isWicket).length;
  const score = match.scoreboard;
  const runRate = calculateRunRate(score.runs, score.legalBalls);
  const context = {
    matchId,
    innings: input.innings,
    over: input.over,
    facts: {
      status: match.status,
      battingTeam: match.teams.home.id === score.battingTeamId
        ? match.teams.home.name
        : match.teams.away.name,
      bowlingTeam: match.teams.home.id === score.bowlingTeamId
        ? match.teams.home.name
        : match.teams.away.name,
      runs: score.runs,
      wickets: score.wickets,
      legalBalls: score.legalBalls,
      runRate: Number(runRate.toFixed(2)),
      target: score.target,
      striker: findPlayerName(match, score.strikerId),
      bowler: findPlayerName(match, score.bowlerId),
      recentRuns,
      recentWickets,
      recentDeliveries: chronological.length,
      recentSequence: chronological
        .map((ball) => describeDelivery(ball, match))
        .join("; "),
    },
  };

  const provider = getMatchPredictionProvider();
  let result;
  let source = provider.name ?? "local";
  try {
    result = await provider.predict(context);
  } catch (error) {
    logger.warn(
      {
        errName: error instanceof Error ? error.name : "UnknownError",
        matchId,
        provider: provider.name ?? "custom",
      },
      "AI prediction provider unavailable; using local forecast",
    );
    result = await new LocalMatchPredictionProvider().predict(context);
    source = "local";
  }

  return {
    ...result,
    source,
    generatedAt: new Date().toISOString(),
    basis: {
      runRate: context.facts.runRate,
      recentRuns,
      recentWickets,
      recentDeliveries: chronological.length,
    },
  };
}
