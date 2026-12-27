import { logger } from "../config/logger.js";
import { BallModel, type Ball } from "../models/ball.model.js";
import {
  InningsSummaryModel,
  type InningsSummaryRecord,
} from "../models/innings-summary.model.js";
import { MatchModel, type Match } from "../models/match.model.js";
import { calculateRunRate, formatOvers } from "../modules/scoring/scoring.js";
import {
  getInningsSummaryProvider,
  LocalInningsSummaryProvider,
  validateInningsSummaryNumbers,
  type InningsSummaryInput,
} from "../providers/ai/innings-summary.provider.js";
import { publishInningsSummaryEvent } from "../realtime/event-publisher.js";
import { isDuplicateKeyError } from "../shared/errors/mongo-errors.js";

function findPlayerName(match: Match, playerId: string): string {
  for (const team of [match.teams.home, match.teams.away]) {
    const found = team.players.find((player) => player.id === playerId);
    if (found) return found.name;
  }
  return playerId;
}

function findTeamName(match: Match, teamId: string): string {
  if (match.teams.home.id === teamId) return match.teams.home.name;
  if (match.teams.away.id === teamId) return match.teams.away.name;
  return teamId;
}

export function buildInningsSummaryInput(
  match: Match,
  innings: number,
  generation: number,
  balls: Ball[],
): InningsSummaryInput | null {
  if (balls.length === 0) return null;

  const firstBall = balls[0]!;
  const isHomeBatting = match.teams.home.players.some(
    (player) => player.id === firstBall.batterId,
  );
  const battingTeam = isHomeBatting ? match.teams.home : match.teams.away;
  const bowlingTeam = isHomeBatting ? match.teams.away : match.teams.home;

  const batterMap = new Map<string, { runs: number; balls: number }>();
  const bowlerMap = new Map<
    string,
    { wickets: number; runsConceded: number; legalBalls: number }
  >();

  let runs = 0;
  let wickets = 0;
  let legalBalls = 0;
  let extras = 0;
  let fours = 0;
  let sixes = 0;

  for (const ball of balls) {
    runs += ball.totalRuns;
    extras += ball.extras;
    if (ball.isLegalDelivery) legalBalls += 1;
    if (ball.isWicket) wickets += 1;
    if (ball.batterRuns === 4) fours += 1;
    if (ball.batterRuns === 6) sixes += 1;

    const batter = batterMap.get(ball.batterId) ?? { runs: 0, balls: 0 };
    batter.runs += ball.batterRuns;
    if (ball.extraType !== "wide") batter.balls += 1;
    batterMap.set(ball.batterId, batter);

    const bowler = bowlerMap.get(ball.bowlerId) ?? {
      wickets: 0,
      runsConceded: 0,
      legalBalls: 0,
    };
    if (ball.isLegalDelivery) bowler.legalBalls += 1;
    const concededExtras =
      ball.extraType === "wide" || ball.extraType === "no_ball"
        ? ball.extras
        : 0;
    bowler.runsConceded += ball.batterRuns + concededExtras;
    if (
      ball.isWicket &&
      !["run_out", "retired_hurt", "obstructing"].includes(
        ball.wicketType ?? "",
      )
    ) {
      bowler.wickets += 1;
    }
    bowlerMap.set(ball.bowlerId, bowler);
  }

  let topBatter: InningsSummaryInput["topBatter"] = null;
  for (const [playerId, stats] of batterMap) {
    if (
      !topBatter ||
      stats.runs > topBatter.runs ||
      (stats.runs === topBatter.runs && stats.balls < topBatter.balls)
    ) {
      topBatter = {
        name: findPlayerName(match, playerId),
        runs: stats.runs,
        balls: stats.balls,
      };
    }
  }

  let topBowler: InningsSummaryInput["topBowler"] = null;
  for (const [playerId, stats] of bowlerMap) {
    if (
      !topBowler ||
      stats.wickets > topBowler.wickets ||
      (stats.wickets === topBowler.wickets &&
        stats.runsConceded < topBowler.runsConceded)
    ) {
      topBowler = {
        name: findPlayerName(match, playerId),
        wickets: stats.wickets,
        runsConceded: stats.runsConceded,
        overs: formatOvers(stats.legalBalls),
      };
    }
  }

  let target: number | null = null;
  if (innings === 2) {
    const firstInnings = match.innings.find((entry) => entry.innings === 1);
    if (firstInnings) {
      target = firstInnings.runs + 1;
    } else if (match.scoreboard.target !== null) {
      target = match.scoreboard.target;
    }
  }

  return {
    matchId: match._id,
    generation,
    innings,
    battingTeamName: findTeamName(match, battingTeam.id),
    bowlingTeamName: findTeamName(match, bowlingTeam.id),
    runs,
    wickets,
    overs: formatOvers(legalBalls),
    runRate: calculateRunRate(runs, legalBalls),
    extras,
    fours,
    sixes,
    target,
    topBatter,
    topBowler,
  };
}

export function serializeInningsSummary(record: InningsSummaryRecord) {
  return {
    matchId: record.matchId,
    generation: record.generation,
    innings: record.innings,
    battingTeamName: record.battingTeamName,
    bowlingTeamName: record.bowlingTeamName,
    runs: record.runs,
    wickets: record.wickets,
    overs: record.overs,
    runRate: record.runRate,
    overview: record.overview,
    highlights: record.highlights,
    provider: record.provider,
    createdAt:
      record.createdAt instanceof Date
        ? record.createdAt.toISOString()
        : String(record.createdAt),
  };
}

export async function generateAndPublishInningsSummary(
  matchId: string,
  generation: number,
  innings: number,
): Promise<InningsSummaryRecord | null> {
  const existing = await InningsSummaryModel.findOne({
    matchId,
    generation,
    innings,
  }).lean();
  if (existing) {
    return existing as InningsSummaryRecord;
  }

  const [match, balls] = await Promise.all([
    MatchModel.findById(matchId).lean(),
    BallModel.find({ matchId, generation, innings }).sort({ seq: 1 }).lean(),
  ]);
  if (!match || balls.length === 0) return null;

  const input = buildInningsSummaryInput(
    match as unknown as Match,
    innings,
    generation,
    balls as unknown as Ball[],
  );
  if (!input) return null;

  const provider = getInningsSummaryProvider();
  let result;
  let providerName = provider.name ?? "local";
  try {
    const candidate = await provider.generateInningsSummary(input);
    if (!validateInningsSummaryNumbers(candidate, input)) {
      logger.warn(
        { matchId, generation, innings, provider: providerName },
        "Innings summary contained unsupported numbers; using local fallback",
      );
      result = await new LocalInningsSummaryProvider().generateInningsSummary(
        input,
      );
      providerName = "local";
    } else {
      result = candidate;
    }
  } catch (error) {
    logger.warn(
      {
        errName: error instanceof Error ? error.name : "UnknownError",
        matchId,
        generation,
        innings,
        provider: providerName,
      },
      "Innings summary provider unavailable; using local fallback",
    );
    result = await new LocalInningsSummaryProvider().generateInningsSummary(
      input,
    );
    providerName = "local";
  }

  const now = new Date();
  let record: InningsSummaryRecord;
  try {
    const created = await InningsSummaryModel.create({
      matchId,
      generation,
      innings,
      battingTeamName: input.battingTeamName,
      bowlingTeamName: input.bowlingTeamName,
      runs: input.runs,
      wickets: input.wickets,
      overs: input.overs,
      runRate: input.runRate,
      overview: result.overview,
      highlights: result.highlights,
      provider: providerName,
      createdAt: now,
    });
    record = created.toObject();
  } catch (error) {
    if (!isDuplicateKeyError(error)) throw error;
    const concurrent = await InningsSummaryModel.findOne({
      matchId,
      generation,
      innings,
    }).lean();
    if (!concurrent) return null;
    return concurrent as InningsSummaryRecord;
  }

  publishInningsSummaryEvent({
    type: "innings_summary",
    matchId,
    data: serializeInningsSummary(record),
  });

  logger.info(
    { matchId, generation, innings, provider: providerName },
    "AI innings summary generated",
  );
  return record;
}

export async function listInningsSummaries(matchId: string) {
  const exists = await MatchModel.exists({ _id: matchId });
  if (!exists) return null;
  const records = await InningsSummaryModel.find({ matchId })
    .sort({ generation: -1, innings: -1 })
    .limit(10)
    .lean();
  return (records as unknown as InningsSummaryRecord[]).map(
    serializeInningsSummary,
  );
}
