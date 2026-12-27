import { describe, expect, it, vi } from "vitest";
import {
  GeminiMatchPredictionProvider,
  type FetchLike,
} from "../providers/ai/gemini.provider.js";
import { LocalMatchPredictionProvider } from "../providers/ai/prediction.provider.js";

const CONTEXT = {
  matchId: "demo",
  innings: 1,
  over: 5,
  facts: {
    phase: "powerplay",
    runRate: 9,
    recentRuns: 14,
    recentLegalBalls: 12,
    recentWickets: 0,
    recentBoundaries: 2,
    recentDots: 3,
    recentDeliveries: 12,
    wicketsInHand: 8,
  },
};

describe("match prediction providers", () => {
  it("normalizes 12-ball momentum to per-over pace and returns calibrated probabilities", async () => {
    const result = await new LocalMatchPredictionProvider().predict(CONTEXT);

    expect(["0-5", "6-10", "11+"]).toContain(result.bucket);
    expect(result.confidence).toBeGreaterThanOrEqual(0.42);
    expect(result.confidence).toBeLessThanOrEqual(0.86);
    expect(result.expectedRuns).toBeDefined();
    expect(result.probabilities).toBeDefined();
    const sum =
      (result.probabilities?.["0-5"] ?? 0) +
      (result.probabilities?.["6-10"] ?? 0) +
      (result.probabilities?.["11+"] ?? 0);
    expect(sum).toBeCloseTo(1, 2);
    expect(result.factors?.length).toBeGreaterThan(0);
    expect(result.reasoning).toContain("14 runs");
  });

  it("scores higher expected runs in the death phase than middle overs", async () => {
    const provider = new LocalMatchPredictionProvider();
    const middle = await provider.predict({
      ...CONTEXT,
      facts: { ...CONTEXT.facts, phase: "middle" },
    });
    const death = await provider.predict({
      ...CONTEXT,
      facts: { ...CONTEXT.facts, phase: "death" },
    });
    expect(death.expectedRuns!).toBeGreaterThan(middle.expectedRuns!);
  });

  it("parses and validates Gemini prediction JSON including enriched fields", async () => {
    const fetchImpl = vi.fn<FetchLike>().mockResolvedValue({
      ok: true,
      status: 200,
      json: vi.fn().mockResolvedValue({
        candidates: [
          {
            content: {
              parts: [
                {
                  text: JSON.stringify({
                    bucket: "11+",
                    confidence: 0.76,
                    expectedRuns: 12.4,
                    probabilities: { "0-5": 0.12, "6-10": 0.34, "11+": 0.54 },
                    reasoning: "Recent momentum favors a high-scoring over.",
                    factors: ["Death overs boost", "8 wickets in hand"],
                  }),
                },
              ],
            },
          },
        ],
      }),
    });
    const provider = new GeminiMatchPredictionProvider({
      apiKey: "test-key",
      model: "test-model",
      fetchImpl,
    });

    await expect(provider.predict(CONTEXT)).resolves.toEqual({
      bucket: "11+",
      confidence: 0.76,
      expectedRuns: 12.4,
      probabilities: { "0-5": 0.12, "6-10": 0.34, "11+": 0.54 },
      reasoning: "Recent momentum favors a high-scoring over.",
      factors: ["Death overs boost", "8 wickets in hand"],
    });
  });

  it("rejects malformed Gemini prediction output", async () => {
    const fetchImpl = vi.fn<FetchLike>().mockResolvedValue({
      ok: true,
      status: 200,
      json: vi.fn().mockResolvedValue({
        candidates: [
          {
            content: {
              parts: [{ text: '{"bucket":"unknown","confidence":0.9}' }],
            },
          },
        ],
      }),
    });
    const provider = new GeminiMatchPredictionProvider({
      apiKey: "test-key",
      model: "test-model",
      fetchImpl,
    });

    await expect(provider.predict(CONTEXT)).rejects.toThrow("invalid bucket");
  });
});
