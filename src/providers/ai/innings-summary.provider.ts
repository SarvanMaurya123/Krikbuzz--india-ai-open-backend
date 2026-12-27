import { env } from "../../config/env.js";
import type {
  InningsSummaryInput,
  InningsSummaryProvider,
  InningsSummaryResult,
} from "./ai-provider.js";
import {
  DEFAULT_GEMINI_MODEL,
  GeminiInningsSummaryProvider,
} from "./gemini.provider.js";

export type {
  InningsSummaryInput,
  InningsSummaryProvider,
  InningsSummaryResult,
} from "./ai-provider.js";

export class LocalInningsSummaryProvider implements InningsSummaryProvider {
  readonly name = "local";

  async generateInningsSummary(
    input: InningsSummaryInput,
  ): Promise<InningsSummaryResult> {
    const overview = `${input.battingTeamName} posted ${input.runs}/${input.wickets} in ${input.overs} overs (run rate ${input.runRate.toFixed(2)}).`;

    const h1 = input.topBatter
      ? `${input.topBatter.name} led the batting with ${input.topBatter.runs} runs off ${input.topBatter.balls} balls.`
      : `${input.battingTeamName} scored ${input.runs} runs with ${input.fours} fours and ${input.sixes} sixes.`;

    const h2 = input.topBowler && input.topBowler.wickets > 0
      ? `${input.topBowler.name} topped the bowling for ${input.bowlingTeamName} with ${input.topBowler.wickets} wickets for ${input.topBowler.runsConceded} runs in ${input.topBowler.overs} overs.`
      : `${input.bowlingTeamName} conceded ${input.extras} extras across ${input.overs} overs.`;

    const h3 =
      input.target !== null
        ? input.runs >= input.target
          ? `${input.battingTeamName} reached the target of ${input.target} runs.`
          : `${input.battingTeamName} finished short of the target of ${input.target} runs.`
        : `Boundary count reached ${input.fours} fours and ${input.sixes} sixes with ${input.extras} extras.`;

    return {
      overview,
      highlights: [h1, h2, h3],
    };
  }
}

function collectNumbers(text: string, target: Set<string>): void {
  for (const match of text.matchAll(/\d+(?:\.\d+)?/g)) {
    target.add(match[0]);
  }
}

export function validateInningsSummaryNumbers(
  result: InningsSummaryResult,
  input: InningsSummaryInput,
): boolean {
  const allowed = new Set<string>();
  collectNumbers(JSON.stringify(input), allowed);
  // Also allow fixed-precision run rate formatting (e.g. 8.00 vs 8)
  allowed.add(input.runRate.toFixed(2));
  allowed.add(input.runRate.toFixed(1));
  // Allow structural list digits only? Better keep strict: check every number
  const allTexts = [result.overview, ...result.highlights];
  for (const line of allTexts) {
    if (/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(line)) {
      return false;
    }
    const nums = line.match(/\d+(?:\.\d+)?/g) ?? [];
    for (const num of nums) {
      if (!allowed.has(num)) return false;
    }
  }
  return true;
}

let overrideProvider: InningsSummaryProvider | null = null;
let cachedProvider: InningsSummaryProvider | null = null;

export function setInningsSummaryProvider(
  provider: InningsSummaryProvider | null,
): void {
  overrideProvider = provider;
  cachedProvider = null;
}

export function getInningsSummaryProvider(): InningsSummaryProvider {
  if (overrideProvider) return overrideProvider;
  if (!cachedProvider) {
    const apiKey = env.GEMINI_API_KEY.trim();
    const useGemini = env.NODE_ENV !== "test" && apiKey.length > 0;
    cachedProvider = useGemini
      ? new GeminiInningsSummaryProvider({
          apiKey,
          model: env.GEMINI_MODEL.trim() || DEFAULT_GEMINI_MODEL,
          timeoutMs: env.AI_ASK_TIMEOUT_MS,
        })
      : new LocalInningsSummaryProvider();
  }
  return cachedProvider;
}
