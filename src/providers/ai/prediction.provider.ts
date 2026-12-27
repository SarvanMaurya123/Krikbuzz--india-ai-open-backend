import { env } from "../../config/env.js";
import type {
  MatchPredictionContext,
  MatchPredictionProbabilities,
  MatchPredictionProvider,
  MatchPredictionResult,
  PredictionBucket,
} from "./ai-provider.js";
import {
  DEFAULT_GEMINI_MODEL,
  GeminiMatchPredictionProvider,
} from "./gemini.provider.js";

function clamp(value: number, minimum: number, maximum: number): number {
  return Math.min(maximum, Math.max(minimum, value));
}

function round2(value: number): number {
  return Number(value.toFixed(2));
}

function computeBucketProbabilities(
  expectedRuns: number,
  spread = 3.6,
): MatchPredictionProbabilities {
  // Approximate bucket mass using Gaussian densities around bucket centers.
  const weight = (center: number) =>
    Math.exp(-0.5 * ((expectedRuns - center) / spread) ** 2);

  const wLow = weight(3.0) + (expectedRuns <= 4 ? 0.15 : 0);
  const wMid = weight(8.0);
  const wHigh = weight(13.5) + (expectedRuns >= 12 ? 0.15 : 0);
  const sum = wLow + wMid + wHigh || 1;

  const pLow = round2(wLow / sum);
  const pMid = round2(wMid / sum);
  const pHigh = round2(Math.max(0, 1 - pLow - pMid));

  return { "0-5": pLow, "6-10": pMid, "11+": pHigh };
}

function winningBucket(
  probabilities: MatchPredictionProbabilities,
): PredictionBucket {
  if (probabilities["0-5"] >= probabilities["6-10"] && probabilities["0-5"] >= probabilities["11+"]) {
    return "0-5";
  }
  if (probabilities["11+"] >= probabilities["6-10"]) {
    return "11+";
  }
  return "6-10";
}

export class LocalMatchPredictionProvider implements MatchPredictionProvider {
  readonly name = "local";

  async predict(
    input: MatchPredictionContext,
  ): Promise<MatchPredictionResult> {
    const runRate = Number(input.facts.runRate ?? 0);
    const recentDeliveries = Number(input.facts.recentDeliveries ?? 0);
    const recentRuns = Number(input.facts.recentRuns ?? 0);
    const recentLegalBalls = Number(
      input.facts.recentLegalBalls ?? Math.min(recentDeliveries, 6),
    );
    const recentWickets = Number(input.facts.recentWickets ?? 0);
    const recentBoundaries = Number(input.facts.recentBoundaries ?? 0);
    const recentDots = Number(input.facts.recentDots ?? 0);
    const phase = String(input.facts.phase ?? "middle");
    const wicketsInHand = Number(
      input.facts.wicketsInHand ?? Math.max(0, 10 - Number(input.facts.wickets ?? 0)),
    );
    const requiredRunRate =
      input.facts.requiredRunRate != null
        ? Number(input.facts.requiredRunRate)
        : null;
    const strikerStrikeRate =
      input.facts.strikerStrikeRate != null
        ? Number(input.facts.strikerStrikeRate)
        : null;
    const bowlerEconomy =
      input.facts.bowlerEconomy != null
        ? Number(input.facts.bowlerEconomy)
        : null;

    // Normalize recent momentum to a 6-ball over instead of summing 2 overs.
    const recentPerOver =
      recentLegalBalls > 0
        ? (recentRuns / recentLegalBalls) * 6
        : runRate > 0
          ? runRate
          : 7.5;

    let expected = runRate > 0 ? runRate * 0.45 + recentPerOver * 0.55 : recentPerOver;

    const phaseBonus =
      phase === "death" ? 1.8 : phase === "powerplay" ? 0.8 : 0;
    const wicketPenalty = Math.min(3.5, recentWickets * 1.35);
    const tailPenalty = wicketsInHand <= 3 ? 1.6 : wicketsInHand <= 5 ? 0.5 : 0;
    const boundaryBoost = Math.min(2.0, recentBoundaries * 0.45);
    const dotPenalty = recentDeliveries > 0 ? (recentDots / recentDeliveries) * 1.8 : 0;

    expected += phaseBonus + boundaryBoost - wicketPenalty - tailPenalty - dotPenalty;

    if (requiredRunRate !== null && Number.isFinite(requiredRunRate)) {
      expected += clamp((requiredRunRate - runRate) * 0.2, -0.8, 1.8);
    }
    if (strikerStrikeRate !== null && Number.isFinite(strikerStrikeRate)) {
      expected += clamp((strikerStrikeRate - 125) * 0.015, -1.0, 1.2);
    }
    if (bowlerEconomy !== null && Number.isFinite(bowlerEconomy)) {
      expected += clamp((bowlerEconomy - 8.0) * 0.2, -1.2, 1.2);
    }

    const expectedRuns = Number(clamp(expected, 1.5, 20).toFixed(1));
    const probabilities = computeBucketProbabilities(expectedRuns);
    const bucket = winningBucket(probabilities);
    const confidence = clamp(
      Number((probabilities[bucket] * 0.92 + 0.14).toFixed(2)),
      0.42,
      0.86,
    );

    const factors: string[] = [
      `Recent pace: ${recentPerOver.toFixed(1)} runs/over vs ${runRate.toFixed(1)} CRR (${phase} phase)`,
    ];
    if (recentWickets > 0) {
      factors.push(
        `${recentWickets} recent wicket${recentWickets === 1 ? "" : "s"} dampen scoring (${wicketsInHand} in hand)`,
      );
    } else if (recentBoundaries > 0) {
      factors.push(
        `${recentBoundaries} recent boundar${recentBoundaries === 1 ? "y" : "ies"} sustain attacking momentum`,
      );
    } else if (recentDots > 0) {
      factors.push(`${recentDots} recent dot balls add pressure`);
    }
    if (requiredRunRate !== null && Number.isFinite(requiredRunRate)) {
      factors.push(`Chase pressure: required rate ${requiredRunRate.toFixed(1)} RPO`);
    } else if (bowlerEconomy !== null && Number.isFinite(bowlerEconomy)) {
      factors.push(`Bowler economy stands at ${bowlerEconomy.toFixed(1)} RPO`);
    }

    return {
      bucket,
      confidence,
      expectedRuns,
      probabilities,
      factors: factors.slice(0, 3),
      reasoning:
        `Projects ~${expectedRuns.toFixed(1)} runs in the ${phase} phase, blending ` +
        `${runRate.toFixed(1)} CRR with ${recentRuns} runs across the latest ${recentDeliveries} deliveries` +
        `${recentWickets > 0 ? ` (${recentWickets} recent wicket${recentWickets === 1 ? "" : "s"})` : ""}.`,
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
          model: env.GEMINI_MODEL.trim() || DEFAULT_GEMINI_MODEL,
          timeoutMs: env.AI_ASK_TIMEOUT_MS,
        })
      : new LocalMatchPredictionProvider();
  }
  return cachedProvider;
}
