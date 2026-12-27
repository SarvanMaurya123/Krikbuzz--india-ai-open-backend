import { env } from "../../config/env.js";
import type {
  BallCommentaryInput,
  CommentaryProvider,
} from "./ai-provider.js";
import {
  DEFAULT_GEMINI_MODEL,
  GeminiCommentaryProvider,
} from "./gemini.provider.js";

export type { CommentaryProvider } from "./ai-provider.js";

function playerName(value: string | undefined, fallback: string): string {
  return value?.trim() || fallback;
}

export class LocalCommentaryProvider implements CommentaryProvider {
  readonly name = "local";

  async generateBallCommentary(input: BallCommentaryInput): Promise<string> {
    const batter = playerName(input.batterName ?? input.batterId, "the batter");
    const bowler = playerName(input.bowlerName ?? input.bowlerId, "the bowler");
    const delivery = `${bowler} to ${batter}`;
    const totalRuns = input.totalRuns ?? input.batterRuns ?? 0;

    if (input.isWicket) {
      const wicketType = input.wicketType
        ? ` (${input.wicketType.replaceAll("_", " ")})`
        : "";
      const dismissed = input.dismissedPlayerName
        ? ` ${input.dismissedPlayerName} departs`
        : " Wicket!";
      return `${delivery}, OUT${wicketType}!${dismissed} after ${totalRuns} run${
        totalRuns === 1 ? "" : "s"
      } on that ball.`;
    }

    if (input.extraType === "wide") {
      const extras = input.extras ?? totalRuns;
      return `${delivery}, wide ball, ${extras} extra run${
        extras === 1 ? "" : "s"
      }.`;
    }
    if (input.extraType === "no_ball") {
      const extras = input.extras ?? 0;
      return `${delivery}, no ball, ${extras} extra run${
        extras === 1 ? "" : "s"
      } and ${input.batterRuns ?? 0} off the bat.`;
    }
    if (input.extraType === "bye" || input.extraType === "leg_bye") {
      const label = input.extraType === "bye" ? "byes" : "leg byes";
      return `${delivery}, ${totalRuns} run${
        totalRuns === 1 ? "" : "s"
      } as ${label}.`;
    }

    const runs = input.batterRuns ?? totalRuns;
    if (runs === 6) return `${delivery}, launched for six!`;
    if (runs === 4) return `${delivery}, driven away for four!`;
    if (runs === 0) return `${delivery}, no run.`;
    return `${delivery}, ${runs} run${runs === 1 ? "" : "s"} scored.`;
  }
}

let overrideProvider: CommentaryProvider | null = null;
let cachedProvider: CommentaryProvider | null = null;

export function setCommentaryProvider(provider: CommentaryProvider | null): void {
  overrideProvider = provider;
  cachedProvider = null;
}

export function getCommentaryProvider(): CommentaryProvider {
  if (overrideProvider) return overrideProvider;
  if (!cachedProvider) {
    const apiKey = env.GEMINI_API_KEY.trim();
    const useGemini = env.NODE_ENV !== "test" && apiKey.length > 0;
    cachedProvider = useGemini
      ? new GeminiCommentaryProvider({
          apiKey,
          model: env.GEMINI_MODEL.trim() || DEFAULT_GEMINI_MODEL,
          timeoutMs: env.AI_COMMENTARY_TIMEOUT_MS,
        })
      : new LocalCommentaryProvider();
  }
  return cachedProvider;
}
