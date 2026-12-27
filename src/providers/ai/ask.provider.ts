import { env } from "../../config/env.js";
import type {
  MatchAnswerProvider,
  VerifiedMatchContext,
} from "./ai-provider.js";
import { formatVerifiedAnswer } from "./answer-template.js";
import {
  DEFAULT_GEMINI_MODEL,
  GeminiMatchAnswerProvider,
} from "./gemini.provider.js";

export type { MatchAnswerProvider, VerifiedMatchContext } from "./ai-provider.js";
export { formatVerifiedAnswer } from "./answer-template.js";
export { validatePhrasedAnswer } from "./answer-template.js";

export class LocalMatchAnswerProvider implements MatchAnswerProvider {
  readonly name = "local";

  async phraseVerifiedAnswer(input: VerifiedMatchContext): Promise<string> {
    return formatVerifiedAnswer(input);
  }
}

let overrideProvider: MatchAnswerProvider | null = null;
let cachedProvider: MatchAnswerProvider | null = null;

export function setMatchAnswerProvider(provider: MatchAnswerProvider | null): void {
  overrideProvider = provider;
  cachedProvider = null;
}

export function getMatchAnswerProvider(): MatchAnswerProvider {
  if (overrideProvider) return overrideProvider;
  if (!cachedProvider) {
    const apiKey = env.GEMINI_API_KEY.trim();
    const useGemini = env.NODE_ENV !== "test" && apiKey.length > 0;
    cachedProvider = useGemini
      ? new GeminiMatchAnswerProvider({
          apiKey,
          model: env.GEMINI_MODEL.trim() || DEFAULT_GEMINI_MODEL,
          timeoutMs: env.AI_ASK_TIMEOUT_MS,
        })
      : new LocalMatchAnswerProvider();
  }
  return cachedProvider;
}
