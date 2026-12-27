import { BallModel, type Ball } from "../../models/ball.model.js";
import {
  MatchReactionModel,
  REACTION_EMOJIS,
  type ReactionEmoji,
} from "../../models/match-reaction.model.js";
import { MatchModel, type Match } from "../../models/match.model.js";
import { publishReactionEvent } from "../../realtime/event-publisher.js";
import { matchStream } from "../../realtime/match-stream.js";
import { AppError } from "../../shared/errors/app-error.js";
import { consumeRateLimit } from "../chat/rate-limit.service.js";
import { calculateRunRate, formatOvers } from "../scoring/scoring.js";

function findPlayerName(match: Match, playerId: string | null): string {
  if (!playerId) return "—";
  for (const team of [match.teams.home, match.teams.away]) {
    const found = team.players.find((player) => player.id === playerId);
    if (found) return found.name;
  }
  return playerId;
}

function emptyCounts(): Record<ReactionEmoji, number> {
  return { "🔥": 0, "👏": 0, "🏏": 0, "😱": 0, "💯": 0, "🎉": 0 };
}

export async function getMatchReactions(matchId: string) {
  const exists = await MatchModel.exists({ _id: matchId });
  if (!exists) {
    throw new AppError(404, "MATCH_NOT_FOUND", "Match not found");
  }
  const doc = await MatchReactionModel.findOne({ matchId }).lean();
  const counts = { ...emptyCounts(), ...(doc?.counts ?? {}) };
  return {
    matchId,
    counts,
    total: doc?.total ?? 0,
  };
}

export async function addMatchReaction(
  matchId: string,
  emoji: ReactionEmoji,
  actorKey: string,
) {
  const exists = await MatchModel.exists({ _id: matchId });
  if (!exists) {
    throw new AppError(404, "MATCH_NOT_FOUND", "Match not found");
  }

  const rl = await consumeRateLimit(
    `krikbuzz:rate:reaction:${actorKey}`,
    20,
    10_000,
  );
  if (!rl.allowed) {
    throw new AppError(429, "RATE_LIMITED", "Too many reactions. Slow down slightly.", {
      "Retry-After": String(Math.max(1, Math.ceil(rl.retryAfterMs / 1000))),
    });
  }

  const updated = await MatchReactionModel.findOneAndUpdate(
    { matchId },
    {
      $inc: {
        [`counts.${emoji}`]: 1,
        total: 1,
      },
    },
    { upsert: true, new: true, setDefaultsOnInsert: true },
  ).lean();

  const counts = { ...emptyCounts(), ...(updated?.counts ?? {}) };
  const total = updated?.total ?? 0;

  publishReactionEvent({
    type: "reaction",
    matchId,
    data: { emoji, counts, total },
  });

  return { matchId, emoji, counts, total };
}

export async function getMatchViewers(matchId: string) {
  const exists = await MatchModel.exists({ _id: matchId });
  if (!exists) {
    throw new AppError(404, "MATCH_NOT_FOUND", "Match not found");
  }
  return {
    matchId,
    viewers: matchStream.subscriberCount(matchId),
  };
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function computeWinProbability(match: Match): {
  battingWinPct: number;
  bowlingWinPct: number;
  battingTeamName: string;
  bowlingTeamName: string;
} {
  const score = match.scoreboard;
  const battingTeam =
    match.teams.home.id === score.battingTeamId
      ? match.teams.home
      : match.teams.away;
  const bowlingTeam =
    match.teams.home.id === score.bowlingTeamId
      ? match.teams.home
      : match.teams.away;

  const wicketsInHand = Math.max(0, 10 - score.wickets);
  const currentRate = calculateRunRate(score.runs, score.legalBalls);
  let battingProb = 50;

  if (match.currentInnings === 2 && score.target !== null) {
    const runsNeeded = Math.max(0, score.target - score.runs);
    const ballsLeft = Math.max(0, match.totalOvers * 6 - score.legalBalls);
    if (runsNeeded === 0) {
      battingProb = 100;
    } else if (ballsLeft === 0 || wicketsInHand === 0) {
      battingProb = 0;
    } else {
      const requiredRate = runsNeeded / (ballsLeft / 6);
      const rateDiff = currentRate - requiredRate;
      const wicketFactor = (wicketsInHand - 5) * 6.5;
      battingProb = clamp(50 + rateDiff * 9 + wicketFactor, 4, 96);
    }
  } else {
    // 1st innings baseline relative to par 8.2 RPO and wickets in hand.
    const rateFactor = score.legalBalls > 0 ? (currentRate - 8.2) * 5.2 : 0;
    const wicketFactor = (wicketsInHand - 7) * 4.5;
    battingProb = clamp(50 + rateFactor + wicketFactor, 18, 84);
  }

  const rounded = Math.round(battingProb);
  return {
    battingWinPct: rounded,
    bowlingWinPct: 100 - rounded,
    battingTeamName: battingTeam.name,
    bowlingTeamName: bowlingTeam.name,
  };
}

export async function getMatchAnalytics(matchId: string) {
  const match = await MatchModel.findById(matchId).lean();
  if (!match) {
    throw new AppError(404, "MATCH_NOT_FOUND", "Match not found");
  }
  const plainMatch = match as unknown as Match;
  const generation = plainMatch.simulator.generation;
  const currentInnings = plainMatch.currentInnings;

  const balls = (await BallModel.find({
    matchId,
    generation,
    innings: currentInnings,
  })
    .sort({ seq: 1 })
    .lean()) as unknown as Ball[];

  const overMap = new Map<
    number,
    { overIndex: number; runs: number; wickets: number; legalBalls: number; boundaries: number }
  >();
  const distribution = {
    dots: 0,
    ones: 0,
    twos: 0,
    threes: 0,
    fours: 0,
    sixes: 0,
    extras: 0,
  };
  const fallOfWickets: Array<{
    wicketNumber: number;
    runs: number;
    over: string;
    batterName: string;
    bowlerName: string;
    wicketType: string | null;
  }> = [];

  let cumulativeRuns = 0;
  let cumulativeWickets = 0;
  let cumulativeLegalBalls = 0;
  let partnershipRuns = 0;
  let partnershipBalls = 0;

  for (const ball of balls) {
    cumulativeRuns += ball.totalRuns;
    if (ball.isLegalDelivery) cumulativeLegalBalls += 1;
    partnershipRuns += ball.totalRuns;
    if (ball.extraType !== "wide") partnershipBalls += 1;

    const ov = overMap.get(ball.overIndex) ?? {
      overIndex: ball.overIndex,
      runs: 0,
      wickets: 0,
      legalBalls: 0,
      boundaries: 0,
    };
    ov.runs += ball.totalRuns;
    if (ball.isLegalDelivery) ov.legalBalls += 1;
    if (ball.isWicket) ov.wickets += 1;
    if (!ball.extraType && (ball.batterRuns === 4 || ball.batterRuns === 6)) {
      ov.boundaries += 1;
    }
    overMap.set(ball.overIndex, ov);

    if (ball.extraType) {
      distribution.extras += 1;
    } else if (ball.batterRuns === 0 && !ball.isWicket) {
      distribution.dots += 1;
    } else if (ball.batterRuns === 1) {
      distribution.ones += 1;
    } else if (ball.batterRuns === 2) {
      distribution.twos += 1;
    } else if (ball.batterRuns === 3) {
      distribution.threes += 1;
    } else if (ball.batterRuns === 4) {
      distribution.fours += 1;
    } else if (ball.batterRuns === 6) {
      distribution.sixes += 1;
    }

    if (ball.isWicket) {
      cumulativeWickets += 1;
      fallOfWickets.push({
        wicketNumber: cumulativeWickets,
        runs: cumulativeRuns,
        over: formatOvers(cumulativeLegalBalls),
        batterName: findPlayerName(
          plainMatch,
          ball.dismissedPlayerId ?? ball.batterId,
        ),
        bowlerName: findPlayerName(plainMatch, ball.bowlerId),
        wicketType: ball.wicketType ?? null,
      });
      partnershipRuns = 0;
      partnershipBalls = 0;
    }
  }

  let runningTotal = 0;
  const overs = [...overMap.values()]
    .sort((a, b) => a.overIndex - b.overIndex)
    .map((ov) => {
      runningTotal += ov.runs;
      return {
        ...ov,
        overNumber: ov.overIndex + 1,
        cumulativeRuns: runningTotal,
      };
    });

  const topBatters = [...plainMatch.scoreboard.batters]
    .sort((a, b) => b.runs - a.runs || a.balls - b.balls)
    .slice(0, 3)
    .map((b) => ({
      name: findPlayerName(plainMatch, b.playerId),
      runs: b.runs,
      balls: b.balls,
      fours: b.fours,
      sixes: b.sixes,
      strikeRate: b.balls > 0 ? Number(((b.runs / b.balls) * 100).toFixed(1)) : 0,
      isOut: b.isOut,
    }));

  const topBowlers = [...plainMatch.scoreboard.bowlers]
    .sort((a, b) => b.wickets - a.wickets || a.runsConceded - b.runsConceded)
    .slice(0, 3)
    .map((b) => ({
      name: findPlayerName(plainMatch, b.playerId),
      wickets: b.wickets,
      runsConceded: b.runsConceded,
      overs: formatOvers(b.balls),
      economy:
        b.balls > 0 ? Number((b.runsConceded / (b.balls / 6)).toFixed(2)) : 0,
    }));

  return {
    matchId,
    innings: currentInnings,
    winProbability: computeWinProbability(plainMatch),
    partnership: {
      runs: partnershipRuns,
      balls: partnershipBalls,
      strikerName: findPlayerName(plainMatch, plainMatch.scoreboard.strikerId),
      nonStrikerName: findPlayerName(
        plainMatch,
        plainMatch.scoreboard.nonStrikerId,
      ),
    },
    distribution,
    overs,
    fallOfWickets,
    topBatters,
    topBowlers,
    viewers: matchStream.subscriberCount(matchId),
    reactionEmojis: REACTION_EMOJIS,
  };
}
