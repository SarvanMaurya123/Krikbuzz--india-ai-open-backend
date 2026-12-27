import { env } from "../../config/env.js";
import { logger } from "../../config/logger.js";
import { ChatMessageModel } from "../../models/chat-message.model.js";
import { MatchModel } from "../../models/match.model.js";
import { UserModel } from "../../models/user.model.js";
import {
  getModerationProvider,
  type ModerationResult,
} from "../../providers/ai/moderation.provider.js";
import { publishChatEvent } from "../../realtime/event-publisher.js";
import type { ChatEvent } from "../../realtime/protocol.js";
import { AppError } from "../../shared/errors/app-error.js";
import { consumeRateLimit } from "./rate-limit.service.js";

export interface ChatMessageResponse {
  id: string;
  matchId: string;
  user: {
    id: string;
    name: string;
  };
  text: string;
  createdAt: string;
}

function normalizeText(text: string): string {
  const normalized = text.replace(/\s+/g, " ").trim();
  if (normalized.length === 0 || normalized.length > 500) {
    throw new AppError(400, "VALIDATION_ERROR", "Message text is invalid");
  }
  return normalized;
}

export async function listChatMessages(
  matchId: string,
  requestedLimit = 50,
): Promise<ChatMessageResponse[]> {
  const matchExists = await MatchModel.exists({ _id: matchId });
  if (!matchExists) {
    throw new AppError(404, "MATCH_NOT_FOUND", "Match not found");
  }

  const limit = Math.min(Math.max(requestedLimit, 1), 200);
  const docs = await ChatMessageModel.find({
    matchId,
    "moderation.status": "approved",
  })
    .sort({ createdAt: -1 })
    .limit(limit)
    .lean();

  const userIds = [
    ...new Set(docs.map((doc) => String(doc.userId))),
  ];
  const users = await UserModel.find({ _id: { $in: userIds } })
    .select("name")
    .lean();
  const names = new Map(
    users.map((user) => [
      String((user as { _id?: unknown })._id),
      user.name,
    ]),
  );

  return [...docs].reverse().map((doc) => ({
    id: String((doc as { _id?: unknown })._id),
    matchId: doc.matchId,
    user: {
      id: String(doc.userId),
      name: names.get(String(doc.userId)) ?? "Cricket Fan",
    },
    text: doc.text,
    createdAt:
      doc.createdAt instanceof Date
        ? doc.createdAt.toISOString()
        : new Date(doc.createdAt ?? Date.now()).toISOString(),
  }));
}

export async function postChatMessage(
  matchId: string,
  userId: string,
  rawText: string,
): Promise<ChatMessageResponse> {
  const text = normalizeText(rawText);

  const matchExists = await MatchModel.exists({ _id: matchId });
  if (!matchExists) {
    throw new AppError(404, "MATCH_NOT_FOUND", "Match not found");
  }

  const rateLimit = await consumeRateLimit(
    `krikbuzz:rate:chat:${userId}`,
    env.CHAT_RATE_LIMIT_COUNT,
    env.CHAT_RATE_LIMIT_WINDOW_MS,
  );
  if (!rateLimit.allowed) {
    throw new AppError(429, "RATE_LIMITED", "Too many chat messages", {
      "Retry-After": String(Math.max(1, Math.ceil(rateLimit.retryAfterMs / 1000))),
    });
  }

  const provider = getModerationProvider();
  const startedAt = Date.now();
  let moderation: ModerationResult;
  try {
    moderation = await provider.moderateText(text);
  } catch (error) {
    logger.warn(
      {
        errName: error instanceof Error ? error.name : "UnknownError",
        matchId,
        userId,
        latencyMs: Date.now() - startedAt,
      },
      "Chat moderation unavailable",
    );
    throw new AppError(
      503,
      "MODERATION_UNAVAILABLE",
      "Chat moderation is temporarily unavailable",
    );
  }

  logger.info(
    {
      matchId,
      userId,
      provider: moderation.provider,
      decision: moderation.status,
      reasonCode: moderation.reasonCode,
      latencyMs: Date.now() - startedAt,
    },
    "Chat moderation decision",
  );

  if (
    moderation.status !== "approved" &&
    moderation.status !== "blocked"
  ) {
    throw new AppError(
      503,
      "MODERATION_UNAVAILABLE",
      "Chat moderation is temporarily unavailable",
    );
  }
  if (moderation.status === "blocked") {
    throw new AppError(422, "MESSAGE_BLOCKED", "Message violates chat policy");
  }

  const user = await UserModel.findById(userId);
  if (!user || user.status === "disabled") {
    throw new AppError(401, "UNAUTHORIZED", "Authentication required");
  }

  const message = await ChatMessageModel.create({
    matchId,
    userId,
    text,
    moderation: {
      status: "approved",
      provider: moderation.provider,
    },
  });

  const messageId = String(
    (message as { _id?: unknown })._id ?? `${matchId}-${Date.now()}`,
  );
  const userName = user.name;
  const createdAt =
    message.createdAt instanceof Date
      ? message.createdAt.toISOString()
      : new Date(message.createdAt ?? Date.now()).toISOString();

  const event: ChatEvent = {
    type: "chat",
    matchId,
    data: {
      id: messageId,
      user: { id: String(userId), name: userName },
      text,
      createdAt,
    },
  };

  publishChatEvent(event);

  return {
    id: messageId,
    matchId,
    user: { id: String(userId), name: userName },
    text,
    createdAt,
  };
}
