import { describe, expect, it, vi } from "vitest";
import {
  GeminiInningsSummaryProvider,
  type FetchLike,
} from "../providers/ai/gemini.provider.js";
import {
  LocalInningsSummaryProvider,
  validateInningsSummaryNumbers,
  type InningsSummaryInput,
} from "../providers/ai/innings-summary.provider.js";

const SAMPLE_INPUT: InningsSummaryInput = {
  matchId: "demo",
  generation: 1,
  innings: 1,
  battingTeamName: "Mumbai Falcons",
  bowlingTeamName: "Chennai Kings",
  runs: 168,
  wickets: 6,
  overs: "20.0",
  runRate: 8.4,
  extras: 9,
  fours: 16,
  sixes: 7,
  target: null,
  topBatter: { name: "Aarav Mehta", runs: 64, balls: 42 },
  topBowler: { name: "Tejas Naik", wickets: 3, runsConceded: 28, overs: "4.0" },
};

describe("innings summary providers", () => {
  it("generates 3 grounded highlights locally and passes numeric validation", async () => {
    const result = await new LocalInningsSummaryProvider().generateInningsSummary(
      SAMPLE_INPUT,
    );
    expect(result.highlights).toHaveLength(3);
    expect(result.overview).toContain("168/6");
    expect(validateInningsSummaryNumbers(result, SAMPLE_INPUT)).toBe(true);
  });

  it("rejects summaries containing invented numbers", () => {
    const hallucinated = {
      overview: "Mumbai Falcons scored 168/6 in 20.0 overs.",
      highlights: [
        "Aarav Mehta scored 99 runs.",
        "Tejas Naik took 3 wickets.",
        "Hit 16 fours and 7 sixes.",
      ] as [string, string, string],
    };
    expect(validateInningsSummaryNumbers(hallucinated, SAMPLE_INPUT)).toBe(false);
  });

  it("parses valid Gemini JSON output with 3 highlights", async () => {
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
                    overview:
                      "Mumbai Falcons reached 168/6 in 20.0 overs at 8.40 per over.",
                    highlights: [
                      "Aarav Mehta scored 64 from 42 balls.",
                      "Tejas Naik claimed 3 wickets for 28 runs in 4.0 overs.",
                      "The innings included 16 fours, 7 sixes, and 9 extras.",
                    ],
                  }),
                },
              ],
            },
          },
        ],
      }),
    });

    const provider = new GeminiInningsSummaryProvider({
      apiKey: "test-key",
      model: "gemini-2.5-flash",
      fetchImpl,
    });
    const result = await provider.generateInningsSummary(SAMPLE_INPUT);
    expect(result.highlights).toHaveLength(3);
    expect(validateInningsSummaryNumbers(result, SAMPLE_INPUT)).toBe(true);
  });
});
