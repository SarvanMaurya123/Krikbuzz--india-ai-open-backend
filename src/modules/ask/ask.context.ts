import type { Ball } from "../../models/ball.model.js";
import type { Match } from "../../models/match.model.js";
import type { VerifiedMatchContext } from "../../providers/ai/ai-provider.js";
import {
  calculateRunRate,
  formatOvers,
} from "../scoring/scoring.js";
import type { AskIntent } from "./ask.intent.js";

export interface MatchPlayer {
  id: string;
  name: string;
  teamId: string;
  teamName: string;
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function containsPhrase(question: string, phrase: string): boolean {
  if (!phrase.trim()) return false;
  return new RegExp(`\\b${escapeRegExp(phrase.trim())}\\b`, "i").test(
    question,
  );
}

export function listMatchPlayers(match: Match): MatchPlayer[] {
  const result: MatchPlayer[] = [];
  for (const team of [match.teams?.home, match.teams?.away]) {
    if (!team) continue;
    for (const player of team.players ?? []) {
      result.push({
        id: player.id,
        name: player.name,
        teamId: team.id,
        teamName: team.name,
      });
    }
  }
  return result;
}

export function resolveMentionedPlayer(
  question: string,
  match: Match,
): MatchPlayer | null {
  const players = listMatchPlayers(match);
  const fullNameMatches = players
    .filter((player) => containsPhrase(question, player.name))
    .sort((left, right) => right.name.length - left.name.length);
  if (fullNameMatches.length > 0) return fullNameMatches[0]!;

  const tokenMatches = players.filter((player) =>
    player.name
      .split(/\s+/)
      .filter((token) => token.length >= 3)
      .some((token) => containsPhrase(question, token)),
  );
  if (tokenMatches.length === 1) return tokenMatches[0]!;
  return null;
}

function findTeamName(match: Match, teamId: string): string {
  if (match.teams?.home?.id === teamId) return match.teams.home.name;
  if (match.teams?.away?.id === teamId) return match.teams.away.name;
  return teamId;
}

function findPlayerName(match: Match, playerId: string): string {
  for (const team of [match.teams?.home, match.teams?.away]) {
    const player = team?.players?.find((entry) => entry.id === playerId);
    if (player) return player.name;
  }
  return playerId;
}

function playerNameMap(match: Match): Map<string, string> {
  const names = new Map<string, string>();
  for (const player of listMatchPlayers(match)) {
    names.set(player.id, player.name);
  }
  return names;
}

function buildCurrentScoreContext(match: Match): VerifiedMatchContext | null {
  const scoreboard = match.scoreboard;
  if (!scoreboard) return null;
  return {
    intent: "current_score",
    question: "",
    facts: {
      battingTeam: findTeamName(match, scoreboard.battingTeamId),
      runs: scoreboard.runs ?? 0,
      wickets: scoreboard.wickets ?? 0,
      overs: formatOvers(scoreboard.legalBalls ?? 0),
    },
  };
}

function buildWicketsAndOversContext(
  match: Match,
): VerifiedMatchContext | null {
  const scoreboard = match.scoreboard;
  if (!scoreboard) return null;
  return {
    intent: "wickets_and_overs",
    question: "",
    facts: {
      battingTeam: findTeamName(match, scoreboard.battingTeamId),
      wickets: scoreboard.wickets ?? 0,
      overs: formatOvers(scoreboard.legalBalls ?? 0),
    },
  };
}

function buildRunRateContext(match: Match): VerifiedMatchContext | null {
  const scoreboard = match.scoreboard;
  if (!scoreboard) return null;
  const runs = scoreboard.runs ?? 0;
  const legalBalls = scoreboard.legalBalls ?? 0;
  return {
    intent: "run_rate",
    question: "",
    facts: {
      battingTeam: findTeamName(match, scoreboard.battingTeamId),
      runs,
      overs: formatOvers(legalBalls),
      runRate: calculateRunRate(runs, legalBalls).toFixed(2),
    },
  };
}

function buildTopScorerContext(match: Match): VerifiedMatchContext | null {
  const batters = match.scoreboard?.batters ?? [];
  const active = batters.filter(
    (batter) =>
      (batter.balls ?? 0) > 0 ||
      (batter.runs ?? 0) > 0 ||
      batter.isOut === true,
  );
  if (active.length === 0) return null;

  let top = active[0]!;
  for (const batter of active.slice(1)) {
    if ((batter.runs ?? 0) > (top.runs ?? 0)) top = batter;
  }

  return {
    intent: "top_scorer",
    question: "",
    facts: {
      playerName: findPlayerName(match, top.playerId),
      runs: top.runs ?? 0,
      balls: top.balls ?? 0,
      fours: top.fours ?? 0,
      sixes: top.sixes ?? 0,
    },
  };
}

function buildTopWicketTakerContext(
  match: Match,
): VerifiedMatchContext | null {
  const bowlers = match.scoreboard?.bowlers ?? [];
  const active = bowlers.filter(
    (bowler) =>
      (bowler.balls ?? 0) > 0 ||
      (bowler.wickets ?? 0) > 0 ||
      (bowler.runsConceded ?? 0) > 0,
  );
  if (active.length === 0) return null;

  let top = active[0]!;
  for (const bowler of active.slice(1)) {
    const wicketDiff = (bowler.wickets ?? 0) - (top.wickets ?? 0);
    if (wicketDiff > 0) {
      top = bowler;
    } else if (
      wicketDiff === 0 &&
      (bowler.runsConceded ?? 0) < (top.runsConceded ?? 0)
    ) {
      top = bowler;
    }
  }

  const wickets = top.wickets ?? 0;
  if (wickets <= 0) {
    return {
      intent: "top_wicket_taker",
      question: "",
      facts: { wickets: 0 },
    };
  }

  return {
    intent: "top_wicket_taker",
    question: "",
    facts: {
      playerName: findPlayerName(match, top.playerId),
      wickets,
      runsConceded: top.runsConceded ?? 0,
      overs: formatOvers(top.balls ?? 0),
    },
  };
}

function buildBatterStatsContext(
  match: Match,
  question: string,
): VerifiedMatchContext | null {
  const scoreboard = match.scoreboard;
  if (!scoreboard) return null;

  const lower = question.toLowerCase();
  let player = resolveMentionedPlayer(question, match);
  if (
    !player &&
    /\b(?:striker|current\s+batter|this\s+batter)\b/.test(lower)
  ) {
    player = listMatchPlayers(match).find(
      (entry) => entry.id === scoreboard.strikerId,
    ) ?? null;
  }
  if (!player) return null;

  const stats = (scoreboard.batters ?? []).find(
    (entry) => entry.playerId === player!.id,
  );
  if (!stats) return null;

  return {
    intent: "batter_stats",
    question: "",
    facts: {
      playerName: player.name,
      runs: stats.runs ?? 0,
      balls: stats.balls ?? 0,
      fours: stats.fours ?? 0,
      sixes: stats.sixes ?? 0,
      isOut: stats.isOut === true,
    },
  };
}

function describeBall(ball: Ball, names: Map<string, string>): string {
  const batter = names.get(ball.batterId) ?? ball.batterId;
  const bowler = names.get(ball.bowlerId) ?? ball.bowlerId;
  const prefix = `#${ball.seq} ${bowler} to ${batter}`;

  if (ball.isWicket) {
    const wicketType = ball.wicketType
      ? ` (${ball.wicketType.replaceAll("_", " ")})`
      : "";
    const runs = ball.totalRuns ?? 0;
    return `${prefix}, wicket${wicketType}${runs > 0 ? `, ${runs} run${runs === 1 ? "" : "s"}` : ", no runs"}`;
  }
  if (ball.extraType === "wide") {
    const extras = ball.extras ?? 0;
    return `${prefix}, wide, ${extras} extra${extras === 1 ? "" : "s"}`;
  }
  if (ball.extraType === "no_ball") {
    const extras = ball.extras ?? 0;
    return `${prefix}, no ball, ${extras} extra${extras === 1 ? "" : "s"} and ${ball.batterRuns ?? 0} off the bat`;
  }
  if (ball.extraType === "bye" || ball.extraType === "leg_bye") {
    const runs = ball.totalRuns ?? 0;
    return `${prefix}, ${runs} ${ball.extraType === "bye" ? "bye" : "leg bye"}${runs === 1 ? "" : "s"}`;
  }
  const runs = ball.batterRuns ?? ball.totalRuns ?? 0;
  if (runs === 0) return `${prefix}, no run`;
  if (runs === 4) return `${prefix}, four runs`;
  if (runs === 6) return `${prefix}, six runs`;
  return `${prefix}, ${runs} run${runs === 1 ? "" : "s"}`;
}

function buildRecentDeliveriesContext(
  match: Match,
  balls: Ball[],
): VerifiedMatchContext | null {
  if (balls.length === 0) return null;
  const names = playerNameMap(match);
  const deliveries = balls.map((ball) => describeBall(ball, names)).join("; ");
  return {
    intent: "recent_deliveries",
    question: "",
    facts: {
      count: balls.length,
      deliveries,
    },
  };
}

function formatInningsLine(
  teamName: string,
  runs: number,
  wickets: number,
  legalBalls: number,
  completed: boolean,
): string {
  return `${teamName} ${runs}/${wickets} in ${formatOvers(legalBalls)} overs${completed ? "" : " (in progress)"}`;
}

function buildInningsTotalsContext(
  match: Match,
  question: string,
): VerifiedMatchContext | null {
  const lower = question.toLowerCase();
  let requested: number | null = null;
  if (/\b(?:first|1st)\s+innings?\b/.test(lower)) requested = 1;
  else if (/\b(?:second|2nd)\s+innings?\b/.test(lower)) requested = 2;

  if (requested !== null) {
    const summary = (match.innings ?? []).find(
      (entry) => entry.innings === requested,
    );
    if (summary) {
      return {
        intent: "innings_totals",
        question: "",
        facts: {
          requestedInnings: requested,
          count: 1,
          totals: formatInningsLine(
            findTeamName(match, summary.battingTeamId),
            summary.runs ?? 0,
            summary.wickets ?? 0,
            summary.legalBalls ?? 0,
            summary.completed === true,
          ),
        },
      };
    }

    if (
      requested === match.currentInnings &&
      match.scoreboard
    ) {
      const scoreboard = match.scoreboard;
      return {
        intent: "innings_totals",
        question: "",
        facts: {
          requestedInnings: requested,
          count: 1,
          totals: formatInningsLine(
            findTeamName(match, scoreboard.battingTeamId),
            scoreboard.runs ?? 0,
            scoreboard.wickets ?? 0,
            scoreboard.legalBalls ?? 0,
            false,
          ),
        },
      };
    }
    return null;
  }

  const summaries = [...(match.innings ?? [])].sort(
    (left, right) => left.innings - right.innings,
  );
  const lines = summaries.map((summary) =>
    formatInningsLine(
      findTeamName(match, summary.battingTeamId),
      summary.runs ?? 0,
      summary.wickets ?? 0,
      summary.legalBalls ?? 0,
      summary.completed === true,
    ),
  );

  const hasCurrentSummary = summaries.some(
    (summary) => summary.innings === match.currentInnings,
  );
  if (!hasCurrentSummary && match.scoreboard) {
    const scoreboard = match.scoreboard;
    lines.push(
      formatInningsLine(
        findTeamName(match, scoreboard.battingTeamId),
        scoreboard.runs ?? 0,
        scoreboard.wickets ?? 0,
        scoreboard.legalBalls ?? 0,
        false,
      ),
    );
  }

  if (lines.length === 0) return null;
  return {
    intent: "innings_totals",
    question: "",
    facts: {
      count: lines.length,
      totals: lines.join("; "),
    },
  };
}

export function buildVerifiedContext(
  intent: AskIntent,
  match: Match,
  question: string,
  recentBalls: Ball[] = [],
): VerifiedMatchContext | null {
  let context: VerifiedMatchContext | null = null;

  switch (intent) {
    case "current_score":
      context = buildCurrentScoreContext(match);
      break;
    case "wickets_and_overs":
      context = buildWicketsAndOversContext(match);
      break;
    case "run_rate":
      context = buildRunRateContext(match);
      break;
    case "top_scorer":
      context = buildTopScorerContext(match);
      break;
    case "top_wicket_taker":
      context = buildTopWicketTakerContext(match);
      break;
    case "batter_stats":
      context = buildBatterStatsContext(match, question);
      break;
    case "recent_deliveries":
      context = buildRecentDeliveriesContext(match, recentBalls);
      break;
    case "innings_totals":
      context = buildInningsTotalsContext(match, question);
      break;
    case "unsupported":
      return null;
  }

  return context ? { ...context, question } : null;
}
