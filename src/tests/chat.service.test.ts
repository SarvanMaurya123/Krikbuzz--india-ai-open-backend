import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../models/chat-message.model.js", () => ({
  ChatMessageModel: {
    create: vi.fn(),
  },
}));

vi.mock("../models/match.model.js", () => ({
  MatchModel: {
    exists: vi.fn(),
  },
}));

vi.mock("../models/user.model.js", () => ({
  UserModel: {
    findById: vi.fn(),
  },
}));

vi.mock("../modules/chat/rate-limit.service.js", () => ({
  consumeRateLimit: vi.fn(),
}));

import { ChatMessageModel } from "../models/chat-message.model.js";
import { MatchModel } from "../models/match.model.js";
import { UserModel } from "../models/user.model.js";
import { postChatMessage } from "../modules/chat/chat.service.js";
import { consumeRateLimit } from "../modules/chat/rate-limit.service.js";
import { setModerationProvider } from "../providers/ai/moderation.provider.js";
import { matchStream } from "../realtime/match-stream.js";
import type { ChatEvent, RealtimeEvent } from "../realtime/protocol.js";

const chatModel = ChatMessageModel as unknown as {
  create: ReturnType<typeof vi.fn>;
};
const matchModel = MatchModel as unknown as {
  exists: ReturnType<typeof vi.fn>;
};
const userModel = UserModel as unknown as {
  findById: ReturnType<typeof vi.fn>;
};
const consumeRateLimitMock = consumeRateLimit as unknown as ReturnType<
  typeof vi.fn
>;

const CREATED_AT = new Date("2026-12-22T12:00:00.000Z");
const baseMessage = {
  _id: "message-1",
  text: "What a fantastic six!",
  createdAt: CREATED_AT,
};

beforeEach(() => {
  vi.clearAllMocks();
  matchModel.exists.mockResolvedValue({ _id: "demo" });
  consumeRateLimitMock.mockResolvedValue({
    allowed: true,
    limit: 5,
    remaining: 4,
    retryAfterMs: 0,
  });
  userModel.findById.mockResolvedValue({
    _id: "user-1",
    name: "Cricket Fan",
    status: "active",
  });
  chatModel.create.mockImplementation(async (document: { text: string }) => ({
    ...baseMessage,
    text: document.text,
  }));
});

afterEach(() => {
  setModerationProvider(null);
});

describe("postChatMessage", () => {
  it("normalizes text, moderates, persists before broadcasting and returns the message", async () => {
    const order: string[] = [];
    const events: ChatEvent[] = [];
    const moderateText = vi.fn().mockImplementation(async () => {
      order.push("moderate");
      return { status: "approved" as const, provider: "test" };
    });
    setModerationProvider({ moderateText });
    chatModel.create.mockImplementation(async (document: { text: string }) => {
      order.push("persist");
      return { ...baseMessage, text: document.text };
    });
    const unsubscribe = matchStream.subscribe("demo", (event) => {
      order.push("broadcast");
      if (event.type === "chat") events.push(event.event);
    });

    const result = await postChatMessage(
      "demo",
      "user-1",
      "  What   a fantastic   six!  ",
    );

    expect(order).toEqual(["moderate", "persist", "broadcast"]);
    expect(consumeRateLimitMock).toHaveBeenCalledWith(
      "krikbuzz:rate:chat:user-1",
      5,
      10_000,
    );
    expect(moderateText).toHaveBeenCalledWith("What a fantastic six!");
    expect(chatModel.create).toHaveBeenCalledWith({
      matchId: "demo",
      userId: "user-1",
      text: "What a fantastic six!",
      moderation: { status: "approved", provider: "test" },
    });
    expect(result).toEqual({
      id: "message-1",
      matchId: "demo",
      user: { id: "user-1", name: "Cricket Fan" },
      text: "What a fantastic six!",
      createdAt: "2026-12-22T12:00:00.000Z",
    });
    expect(events).toEqual([
      {
        type: "chat",
        matchId: "demo",
        data: {
          id: "message-1",
          user: { id: "user-1", name: "Cricket Fan" },
          text: "What a fantastic six!",
          createdAt: "2026-12-22T12:00:00.000Z",
        },
      },
    ]);
    unsubscribe();
  });

  it("returns 422 for blocked content without persisting or broadcasting", async () => {
    setModerationProvider({
      moderateText: vi.fn().mockResolvedValue({
        status: "blocked",
        provider: "test",
        reasonCode: "ABUSE",
      }),
    });
    const events: RealtimeEvent[] = [];
    const unsubscribe = matchStream.subscribe("demo", (event) => events.push(event));

    await expect(
      postChatMessage("demo", "user-1", "you are an idiot"),
    ).rejects.toMatchObject({
      statusCode: 422,
      code: "MESSAGE_BLOCKED",
    });

    expect(chatModel.create).not.toHaveBeenCalled();
    expect(events).toEqual([]);
    unsubscribe();
  });

  it("fails closed with 503 when moderation is unavailable", async () => {
    setModerationProvider({
      moderateText: vi.fn().mockRejectedValue(new Error("provider down")),
    });
    const events: RealtimeEvent[] = [];
    const unsubscribe = matchStream.subscribe("demo", (event) => events.push(event));

    await expect(
      postChatMessage("demo", "user-1", "What a fantastic six!"),
    ).rejects.toMatchObject({
      statusCode: 503,
      code: "MODERATION_UNAVAILABLE",
    });

    expect(chatModel.create).not.toHaveBeenCalled();
    expect(events).toEqual([]);
    unsubscribe();
  });

  it("returns 429 with Retry-After before moderation or persistence when rate limited", async () => {
    consumeRateLimitMock.mockResolvedValue({
      allowed: false,
      limit: 5,
      remaining: 0,
      retryAfterMs: 1_500,
    });
    const moderateText = vi.fn();
    setModerationProvider({ moderateText });

    await expect(
      postChatMessage("demo", "user-1", "What a fantastic six!"),
    ).rejects.toMatchObject({
      statusCode: 429,
      code: "RATE_LIMITED",
      headers: { "Retry-After": "2" },
    });

    expect(moderateText).not.toHaveBeenCalled();
    expect(chatModel.create).not.toHaveBeenCalled();
  });

  it("returns 404 before consuming rate limit when the match does not exist", async () => {
    matchModel.exists.mockResolvedValue(null);

    await expect(
      postChatMessage("missing", "user-1", "Hello"),
    ).rejects.toMatchObject({
      statusCode: 404,
      code: "MATCH_NOT_FOUND",
    });
    expect(consumeRateLimitMock).not.toHaveBeenCalled();
    expect(chatModel.create).not.toHaveBeenCalled();
  });

  it("rejects invalid message length before touching persistence", async () => {
    await expect(
      postChatMessage("demo", "user-1", "x".repeat(501)),
    ).rejects.toMatchObject({
      statusCode: 400,
      code: "VALIDATION_ERROR",
    });
    expect(matchModel.exists).not.toHaveBeenCalled();
    expect(consumeRateLimitMock).not.toHaveBeenCalled();
    expect(chatModel.create).not.toHaveBeenCalled();
  });
});
