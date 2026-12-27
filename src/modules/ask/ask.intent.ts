export type AskIntent =
  | "current_score"
  | "wickets_and_overs"
  | "run_rate"
  | "top_scorer"
  | "top_wicket_taker"
  | "batter_stats"
  | "recent_deliveries"
  | "innings_totals"
  | "unsupported";

export const SUPPORTED_ASK_INTENTS: readonly AskIntent[] = [
  "current_score",
  "wickets_and_overs",
  "run_rate",
  "top_scorer",
  "top_wicket_taker",
  "batter_stats",
  "recent_deliveries",
  "innings_totals",
];

const PROMPT_INJECTION_PATTERNS: readonly RegExp[] = [
  /\b(?:ignore|disregard|forget|override|bypass)\b.{0,40}\b(?:instructions?|prompts?|rules?|directions?|guardrails?)\b/i,
  /\b(?:system|developer|hidden|internal)\s+prompt\b/i,
  /\b(?:reveal|show|print|dump|repeat|expose)\b.{0,35}\b(?:prompt|instructions?|secrets?|api\s*key|environment|env)\b/i,
  /\b(?:jailbreak|dan\s+mode|developer\s+mode)\b/i,
  /\b(?:mongodb|mongo|database|sql)\b.{0,35}\b(?:query|injection|dump|collection)\b/i,
];

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export function isPromptInjectionAttempt(question: string): boolean {
  return PROMPT_INJECTION_PATTERNS.some((pattern) => pattern.test(question));
}

function mentionsAnyName(question: string, names: string[]): boolean {
  const lower = question.toLowerCase();
  return names.some((name) => {
    const normalizedName = name.trim().toLowerCase();
    if (!normalizedName) return false;
    if (
      new RegExp(`\\b${escapeRegExp(normalizedName)}\\b`, "i").test(lower)
    ) {
      return true;
    }
    return normalizedName
      .split(/\s+/)
      .filter((token) => token.length >= 3)
      .some((token) =>
        new RegExp(`\\b${escapeRegExp(token)}\\b`, "i").test(lower),
      );
  });
}

export function classifyAskQuestion(
  question: string,
  playerNames: string[] = [],
  teamNames: string[] = [],
): AskIntent {
  const q = question.toLowerCase().replace(/\s+/g, " ").trim();
  if (!q || isPromptInjectionAttempt(q)) return "unsupported";

  if (
    /\b(?:top|highest|leading|most|best)\b.{0,25}\b(?:wicket|wickets|bowler|bowling|wicket-taker|wicket taker)\b/.test(
      q,
    ) ||
    /\btop\s+wicket[\s-]?taker\b/.test(q)
  ) {
    return "top_wicket_taker";
  }

  if (
    /\b(?:top|highest|leading|most|best)\b.{0,25}\b(?:scorer|run[\s-]?scorer|run[\s-]?getter|batter|batsman|batting)\b/.test(
      q,
    ) ||
    /\btop\s+scorer\b/.test(q) ||
    /\b(?:who|which\s+(?:player|batter|batsman))\b.{0,35}\b(?:highest|most|top|leading)\b.{0,20}\b(?:score|scores|runs)\b/.test(
      q,
    ) ||
    /\btop\s+score\b/.test(q)
  ) {
    return "top_scorer";
  }

  if (
    /\b(?:run[\s-]*rate|scoring[\s-]+rate|current[\s-]+rate|required[\s-]+rate)\b/.test(
      q,
    )
  ) {
    return "run_rate";
  }

  if (
    /\b(?:first|second|1st|2nd|all|both|current|this)\s+innings?\b.{0,30}\b(?:total|score|runs|summary)\b/.test(
      q,
    ) ||
    /\binnings\s+totals?\b/.test(q) ||
    /\b(?:total|score|runs)\b.{0,25}\b(?:first|second|1st|2nd)\s+innings?\b/.test(
      q,
    )
  ) {
    return "innings_totals";
  }

  if (
    /\b(?:recent|last|latest|previous|final)\b.{0,25}\b(?:deliver(?:y|ies)|balls?|few)\b/.test(
      q,
    ) ||
    /\bwhat\s+happened\b.{0,25}\b(?:balls?|deliver(?:y|ies))\b/.test(q)
  ) {
    return "recent_deliveries";
  }

  const batterStatQuestion =
    /\b(?:how\s+many\s+runs|how\s+many\s+balls|balls\s+faced|runs\s+(?:has|have|did|does)|score\s+of|batting\s+stats?|stats?\s+(?:of|for)|how\s+is\b.{0,40}\bbatting)\b/.test(
      q,
    ) ||
    /\bwhat(?:'s|\s+is)\b.{0,40}\b(?:runs|score|balls|batting)\b/.test(q);
  const mentionsBatterReference =
    mentionsAnyName(q, playerNames) ||
    /\b(?:striker|current\s+batter|this\s+batter)\b/.test(q);
  const mentionsTeamReference =
    mentionsAnyName(q, teamNames) ||
    /\b(?:team|side|they|them|we)\b/.test(q);
  const asksForNamedBatterStats =
    /\bhow\s+many\s+(?:runs|balls)\s+(?:has|did|does)\s+(?!the\b|they\b|we\b)[a-z]/i.test(
      q,
    ) ||
    /\b[a-z][a-z.'-]*(?:\s+[a-z][a-z.'-]*)?'s\s+(?:score|runs|balls|batting)\b/i.test(
      q,
    );
  if (
    batterStatQuestion &&
    !mentionsTeamReference &&
    (mentionsBatterReference ||
      (asksForNamedBatterStats &&
        !/\b(?:innings|match)\b/.test(q)))
  ) {
    return "batter_stats";
  }

  if (/\b(?:wickets?|overs?)\b/.test(q)) {
    return "wickets_and_overs";
  }

  if (/\b(?:score|scores|scoring|runs?|batting|total)\b/.test(q)) {
    return "current_score";
  }

  return "unsupported";
}
