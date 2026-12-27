import { env } from "../../config/env.js";
import { logger } from "../../config/logger.js";
import type {
  ModerationProvider,
  ModerationResult,
} from "./ai-provider.js";
import {
  DEFAULT_GEMINI_MODEL,
  GeminiModerationProvider,
} from "./gemini.provider.js";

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
    pattern: /\b(?:fuck|fucking|shit|bitch|asshole|bastard|dick|crap)\b/i,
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

export class ResilientModerationProvider implements ModerationProvider {
  private readonly local = new LocalModerationProvider();
  private cooldownUntil = 0;

  constructor(
    private readonly primary: ModerationProvider,
    private readonly primaryName: string,
    private readonly cooldownMs = 15_000,
  ) {}

  async moderateText(input: string): Promise<ModerationResult> {
    const localResult = await this.local.moderateText(input);
    if (localResult.status === "blocked") {
      return localResult;
    }

    if (Date.now() < this.cooldownUntil) {
      return { status: "approved", provider: "local" };
    }

    try {
      return await this.primary.moderateText(input);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (/429/.test(message)) {
        this.cooldownUntil = Date.now() + this.cooldownMs;
      }
      logger.warn(
        {
          provider: this.primaryName,
          errMessage: message,
          cooldownMs: Date.now() < this.cooldownUntil ? this.cooldownMs : 0,
        },
        "Primary moderation provider unavailable; falling back to local safety rules",
      );
      return { status: "approved", provider: "local" };
    }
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
    if (env.NODE_ENV !== "test") {
      const apiKey = env.GEMINI_API_KEY.trim();
      if (apiKey) {
        cachedProvider = new ResilientModerationProvider(
          new GeminiModerationProvider({
            apiKey,
            model: env.GEMINI_MODEL.trim() || DEFAULT_GEMINI_MODEL,
            timeoutMs: env.MODERATION_TIMEOUT_MS,
            maxAttempts: env.MODERATION_MAX_ATTEMPTS,
          }),
          "gemini",
        );
      }
    }

    cachedProvider ??= new LocalModerationProvider();
  }
  return cachedProvider;
}
