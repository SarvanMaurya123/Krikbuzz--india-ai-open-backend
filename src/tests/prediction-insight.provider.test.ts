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
    runRate: 9,
    recentRuns: 14,
    recentWickets: 0,
    recentDeliveries: 6,
  },
};

describe("match prediction providers", () => {
  it("uses verified context for a bounded local forecast", async () => {
    const result = await new LocalMatchPredictionProvider().predict(CONTEXT);

    expect(["0-5", "6-10", "11+"]).toContain(result.bucket);
    expect(result.confidence).toBeGreaterThanOrEqual(0.55);
    expect(result.confidence).toBeLessThanOrEqual(0.82);
    expect(result.reasoning).toContain("14 runs");
  });

  it("parses and validates Gemini prediction JSON", async () => {
    const fetchImpl = vi.fn<FetchLike>().mockResolvedValue({
      ok: true,
      status: 200,
      json: vi.fn().mockResolvedValue({
        candidates: [
          {
            content: {
              parts: [
                {
                  text:
                    '{"bucket":"11+","confidence":0.76,"reasoning":"Recent momentum favors a high-scoring over."}',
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
      reasoning: "Recent momentum favors a high-scoring over.",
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

    await expect(provider.predict(CONTEXT)).rejects.toThrow(
      "invalid bucket",
    );
  });
});
