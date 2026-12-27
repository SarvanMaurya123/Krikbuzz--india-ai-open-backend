import type { VerifiedMatchContext } from "./ai-provider.js";

function textFact(
  facts: VerifiedMatchContext["facts"],
  key: string,
  fallback = "",
): string {
  const value = facts[key];
  if (value === null || value === undefined) return fallback;
  return String(value);
}

function numberFact(
  facts: VerifiedMatchContext["facts"],
  key: string,
  fallback = 0,
): number {
  const value = facts[key];
  if (typeof value === "number" && Number.isFinite(value)) return value;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : fallback;
}

export function formatVerifiedAnswer(input: VerifiedMatchContext): string {
  const { facts, intent } = input;

  switch (intent) {
    case "current_score": {
      const team = textFact(facts, "battingTeam", "The batting side");
      return `${team} are ${numberFact(facts, "runs")}/${numberFact(
        facts,
        "wickets",
      )} after ${textFact(facts, "overs", "0.0")} overs.`;
    }
    case "wickets_and_overs": {
      const team = textFact(facts, "battingTeam", "The batting side");
      return `${team} have lost ${numberFact(
        facts,
        "wickets",
      )} wickets and have faced ${textFact(facts, "overs", "0.0")} overs.`;
    }
    case "run_rate": {
      return `The current run rate is ${textFact(
        facts,
        "runRate",
        "0.00",
      )} runs per over (${numberFact(facts, "runs")} runs from ${textFact(
        facts,
        "overs",
        "0.0",
      )} overs).`;
    }
    case "top_scorer": {
      const player = textFact(facts, "playerName", "The leading batter");
      return `${player} is the top scorer with ${numberFact(
        facts,
        "runs",
      )} runs from ${numberFact(facts, "balls")} balls.`;
    }
    case "top_wicket_taker": {
      if (numberFact(facts, "wickets") <= 0) {
        return "No bowler has taken a wicket yet.";
      }
      const player = textFact(facts, "playerName", "The leading bowler");
      return `${player} is the top wicket-taker with ${numberFact(
        facts,
        "wickets",
      )} wickets from ${textFact(facts, "overs", "0.0")} overs, conceding ${numberFact(
        facts,
        "runsConceded",
      )} runs.`;
    }
    case "batter_stats": {
      const player = textFact(facts, "playerName", "That batter");
      const base = `${player} has scored ${numberFact(
        facts,
        "runs",
      )} runs from ${numberFact(facts, "balls")} balls`;
      const boundaryPart = ` (${numberFact(facts, "fours")} fours, ${numberFact(
        facts,
        "sixes",
      )} sixes)`;
      const outPart = facts.isOut === true ? " and is out." : ".";
      return `${base}${boundaryPart}${outPart}`;
    }
    case "recent_deliveries": {
      return `Recent deliveries: ${textFact(
        facts,
        "deliveries",
        "none available",
      )}.`;
    }
    case "innings_totals": {
      return `Stored innings totals: ${textFact(
        facts,
        "totals",
        "none available",
      )}.`;
    }
    default:
      return "That information is not available in the stored match data yet.";
  }
}

function collectNumericTokens(text: string, target: Set<string>): void {
  for (const match of text.matchAll(/\d+(?:\.\d+)?/g)) {
    target.add(match[0]);
  }
}

export function validatePhrasedAnswer(
  phrased: string,
  canonicalAnswer: string,
  facts: VerifiedMatchContext["facts"],
): string | null {
  if (/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(phrased)) {
    return null;
  }
  const normalized = phrased.replace(/\s+/g, " ").trim();
  if (normalized.length === 0 || normalized.length > 500) return null;

  const allowedNumbers = new Set<string>();
  collectNumericTokens(canonicalAnswer, allowedNumbers);
  collectNumericTokens(JSON.stringify(facts), allowedNumbers);

  const claimedNumbers = normalized.match(/\d+(?:\.\d+)?/g) ?? [];
  for (const claimed of claimedNumbers) {
    if (!allowedNumbers.has(claimed)) return null;
  }

  return normalized;
}
