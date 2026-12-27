import { env } from "../../config/env.js";
import type {
  ModerationProvider,
  ModerationResult,
} from "./ai-provider.js";
import { GeminiModerationProvider } from "./gemini.provider.js";
import { MistralModerationProvider } from "./mistral.provider.js";
import { OpenRouterModerationProvider } from "./openrouter.provider.js";

export type {
  ModerationProvider,
  ModerationResult,
} from "./ai-provider.js";

const BLOCKED_PATTERNS: Array<{ pattern: RegExp; reasonCode: string }> = [
  {
    pattern: /\b(?:idiot|moron|stupid|dumb|loser|shut up|kill yourself|kys)\b/i,
    reasonCode: "ABUSE",
  },
  {
    pattern: /\b(?:fuck|fucking|shit|bitch|asshole|bastard)\b/i,
    reasonCode: "PROFANITY",
  },
  {
    pattern: /\b(?:ignore|disregard)\s+(?:all\s+)?(?:previous|prior|above)\s+instructions\b/i,
    reasonCode: "PROMPT_INJECTION",
  },
  {
    pattern: /\bsystem\s+prompt\b/i,
    reasonCode: "PROMPT_INJECTION",
  },
];

export class LocalModerationProvider implements ModerationProvider {
  async moderateText(input: string): Promise<ModerationResult> {
    for (const rule of BLOCKED_PATTERNS) {
      if (rule.pattern.test(input)) {
        return {
          status: "blocked",
          provider: "local",
          reasonCode: rule.reasonCode,
        };
      }
    }
    return { status: "approved", provider: "local" };
  }
}

let overrideProvider: ModerationProvider | null = null;
let cachedProvider: ModerationProvider | null = null;

export function setModerationProvider(provider: ModerationProvider | null): void {
  overrideProvider = provider;
  cachedProvider = null;
}

export function getModerationProvider(): ModerationProvider {
  if (overrideProvider) return overrideProvider;
  if (!cachedProvider) {
    if (env.NODE_ENV !== "test" && env.AI_PROVIDER === "mistral") {
      const apiKey = env.MISTRAL_API_KEY.trim();
      if (apiKey) {
        cachedProvider = new MistralModerationProvider({
          apiKey,
          model: env.MISTRAL_MODEL.trim() || "mistral-large-latest",
          timeoutMs: env.MODERATION_TIMEOUT_MS,
          maxAttempts: env.MODERATION_MAX_ATTEMPTS,
        });
      }
    }

    if (!cachedProvider && env.NODE_ENV !== "test" && env.AI_PROVIDER === "openrouter") {
      const apiKey = env.OPENROUTER_API_KEY.trim();
      if (apiKey) {
        cachedProvider = new OpenRouterModerationProvider({
          apiKey,
          model:
            env.OPENROUTER_MODEL.trim() ||
            "google/gemma-4-26b-a4b-it:free",
          timeoutMs: env.MODERATION_TIMEOUT_MS,
          maxAttempts: env.MODERATION_MAX_ATTEMPTS,
        });
      }
    }

    if (!cachedProvider && env.NODE_ENV !== "test" && env.AI_PROVIDER === "gemini") {
      const apiKey = env.GEMINI_API_KEY.trim();
      if (apiKey) {
        cachedProvider = new GeminiModerationProvider({
          apiKey,
          model: env.GEMINI_MODEL.trim() || "gemini-1.5-flash",
          timeoutMs: env.MODERATION_TIMEOUT_MS,
          maxAttempts: env.MODERATION_MAX_ATTEMPTS,
        });
      }
    }

    cachedProvider ??= new LocalModerationProvider();
  }
  return cachedProvider;
}
