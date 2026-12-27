import { env } from "../../config/env.js";
import type {
  MatchPredictionContext,
  MatchPredictionProvider,
  MatchPredictionResult,
} from "./ai-provider.js";
import { GeminiMatchPredictionProvider } from "./gemini.provider.js";

function clamp(value: number, minimum: number, maximum: number): number {
  return Math.min(maximum, Math.max(minimum, value));
}

export class LocalMatchPredictionProvider implements MatchPredictionProvider {
  readonly name = "local";

  async predict(
    input: MatchPredictionContext,
  ): Promise<MatchPredictionResult> {
    const runRate = Number(input.facts.runRate ?? 0);
    const recentRuns = Number(input.facts.recentRuns ?? 0);
    const recentWickets = Number(input.facts.recentWickets ?? 0);
    const recentDeliveries = Number(input.facts.recentDeliveries ?? 0);
    const momentum = recentDeliveries > 0 ? recentRuns : runRate;
    const expectedRuns = clamp(runRate * 0.35 + momentum * 0.65, 0, 30);
    const wicketPenalty = Math.min(4, recentWickets * 1.5);
    const adjustedRuns = clamp(expectedRuns - wicketPenalty, 0, 30);

    const bucket =
      adjustedRuns <= 5 ? "0-5" : adjustedRuns <= 10 ? "6-10" : "11+";
    const threshold = bucket === "0-5" ? 5 : bucket === "6-10" ? 10 : 16;
    const distance = Math.abs(adjustedRuns - threshold);
    const confidence = clamp(0.55 + distance * 0.025, 0.55, 0.82);

    return {
      bucket,
      confidence: Number(confidence.toFixed(2)),
      reasoning:
        `The forecast blends a ${runRate.toFixed(1)} run-rate baseline ` +
        `with ${recentRuns} runs from the latest ${recentDeliveries} deliveries; ` +
        `${recentWickets} recent wicket${recentWickets === 1 ? "" : "s"} lowers the estimate.`,
    };
  }
}

let overrideProvider: MatchPredictionProvider | null = null;
let cachedProvider: MatchPredictionProvider | null = null;

export function setMatchPredictionProvider(
  provider: MatchPredictionProvider | null,
): void {
  overrideProvider = provider;
  cachedProvider = null;
}

export function getMatchPredictionProvider(): MatchPredictionProvider {
  if (overrideProvider) return overrideProvider;
  if (!cachedProvider) {
    const apiKey = env.GEMINI_API_KEY.trim();
    const useGemini = env.NODE_ENV !== "test" && apiKey.length > 0;
    cachedProvider = useGemini
      ? new GeminiMatchPredictionProvider({
          apiKey,
          model: env.GEMINI_MODEL.trim() || "gemini-1.5-flash",
          timeoutMs: env.AI_ASK_TIMEOUT_MS,
        })
      : new LocalMatchPredictionProvider();
  }
  return cachedProvider;
}
