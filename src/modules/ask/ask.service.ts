import { env } from "../../config/env.js";
import { logger } from "../../config/logger.js";
import { BallModel, type Ball } from "../../models/ball.model.js";
import { MatchModel, type Match } from "../../models/match.model.js";
import {
  formatVerifiedAnswer,
  getMatchAnswerProvider,
  validatePhrasedAnswer,
} from "../../providers/ai/ask.provider.js";
import type { VerifiedMatchContext } from "../../providers/ai/ai-provider.js";
import { AppError } from "../../shared/errors/app-error.js";
import { consumeRateLimit } from "../chat/rate-limit.service.js";
import {
  buildVerifiedContext,
  listMatchPlayers,
} from "./ask.context.js";
import {
  classifyAskQuestion,
  isPromptInjectionAttempt,
} from "./ask.intent.js";

export const ASK_UNSUPPORTED_ANSWER =
  "I can only answer questions about stored match facts such as the current score, wickets and overs, run rate, top scorer, top wicket-taker, a named batter's score and balls faced, recent deliveries, or innings totals. I can't answer that from the stored match data.";
export const ASK_UNAVAILABLE_ANSWER =
  "That information is not available in the stored match data yet.";

const RECENT_BALL_LIMIT = 5;
const MAX_QUESTION_LENGTH = 500;

async function resolveLean<T>(value: unknown): Promise<T> {
  if (
    typeof value === "object" &&
    value !== null &&
    "lean" in value &&
    typeof (value as { lean?: unknown }).lean === "function"
  ) {
    return (value as { lean: () => Promise<T> }).lean();
  }
  return value as T;
}

function normalizeQuestion(rawQuestion: string): string {
  const question = rawQuestion.replace(/\s+/g, " ").trim();
  if (question.length === 0 || question.length > MAX_QUESTION_LENGTH) {
    throw new AppError(400, "VALIDATION_ERROR", "Question is invalid");
  }
  return question;
}

async function loadRecentBalls(matchId: string): Promise<Ball[]> {
  const query = BallModel.find({ matchId })
    .sort({ seq: -1 })
    .limit(RECENT_BALL_LIMIT);
  const balls = await resolveLean<Ball[]>(query);
  return [...(balls ?? [])].reverse();
}

function hasAnyNumber(answer: string): boolean {
  return /\d/.test(answer);
}

async function phraseVerifiedContext(
  context: VerifiedMatchContext,
  canonicalAnswer: string,
  matchId: string,
): Promise<{ answer: string; mode: "provider" | "fallback" }> {
  const provider = getMatchAnswerProvider();
  const startedAt = Date.now();
  try {
    const candidate = await provider.phraseVerifiedAnswer(context);
    const validated = validatePhrasedAnswer(
      candidate,
      canonicalAnswer,
      context.facts,
    );
    if (
      validated === null ||
      (hasAnyNumber(canonicalAnswer) && !hasAnyNumber(validated))
    ) {
      logger.warn(
        {
          matchId,
          intent: context.intent,
          provider: provider.name ?? "custom",
          latencyMs: Date.now() - startedAt,
        },
        "Ask Match provider output rejected; using deterministic answer",
      );
      return { answer: canonicalAnswer, mode: "fallback" };
    }
    logger.info(
      {
        matchId,
        intent: context.intent,
        provider: provider.name ?? "custom",
        latencyMs: Date.now() - startedAt,
        answerMode: "provider",
      },
      "Ask Match answered",
    );
    return { answer: validated, mode: "provider" };
  } catch (error) {
    logger.warn(
      {
        errName: error instanceof Error ? error.name : "UnknownError",
        matchId,
        intent: context.intent,
        provider: provider.name ?? "custom",
        latencyMs: Date.now() - startedAt,
      },
      "Ask Match provider unavailable; using deterministic answer",
    );
    return { answer: canonicalAnswer, mode: "fallback" };
  }
}

export async function askMatch(
  matchId: string,
  rawQuestion: string,
  actorKey = "anonymous",
): Promise<{ answer: string }> {
  const question = normalizeQuestion(rawQuestion);

  const match = await resolveLean<Match | null>(
    MatchModel.findById(matchId),
  );
  if (!match) {
    throw new AppError(404, "MATCH_NOT_FOUND", "Match not found");
  }

  const rateLimit = await consumeRateLimit(
    `krikbuzz:rate:ask:${actorKey}`,
    env.ASK_RATE_LIMIT_COUNT,
    env.ASK_RATE_LIMIT_WINDOW_MS,
  );
  if (!rateLimit.allowed) {
    throw new AppError(429, "RATE_LIMITED", "Too many Ask Match requests", {
      "Retry-After": String(
        Math.max(1, Math.ceil(rateLimit.retryAfterMs / 1000)),
      ),
    });
  }

  if (isPromptInjectionAttempt(question)) {
    logger.info(
      { matchId, intent: "unsupported", answerMode: "refusal" },
      "Ask Match question rejected as prompt injection",
    );
    return { answer: ASK_UNSUPPORTED_ANSWER };
  }

  const playerNames = listMatchPlayers(match).map((player) => player.name);
  const teamNames = [match.teams?.home?.name, match.teams?.away?.name].filter(
    (name): name is string => typeof name === "string" && name.length > 0,
  );
  const intent = classifyAskQuestion(question, playerNames, teamNames);
  if (intent === "unsupported") {
    logger.info(
      { matchId, intent, answerMode: "refusal" },
      "Ask Match question unsupported",
    );
    return { answer: ASK_UNSUPPORTED_ANSWER };
  }

  const recentBalls =
    intent === "recent_deliveries" ? await loadRecentBalls(matchId) : [];
  const context = buildVerifiedContext(
    intent,
    match,
    question,
    recentBalls,
  );
  if (!context) {
    logger.info(
      { matchId, intent, answerMode: "unavailable" },
      "Ask Match data unavailable",
    );
    return { answer: ASK_UNAVAILABLE_ANSWER };
  }

  const canonicalAnswer = formatVerifiedAnswer(context);
  const { answer, mode } = await phraseVerifiedContext(
    context,
    canonicalAnswer,
    matchId,
  );

  return { answer: mode === "provider" ? answer : canonicalAnswer };
}

export const askMatchQuestion = askMatch;
