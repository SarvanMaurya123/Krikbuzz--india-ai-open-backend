import { EventEmitter } from "node:events";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../models/ball.model.js", () => ({
  BallModel: { watch: vi.fn() },
}));

vi.mock("../models/chat-message.model.js", () => ({
  ChatMessageModel: { watch: vi.fn() },
}));

vi.mock("../models/commentary.model.js", () => ({
  CommentaryModel: { watch: vi.fn() },
}));

vi.mock("../models/user.model.js", () => ({
  UserModel: { findById: vi.fn() },
}));

import { BallModel } from "../models/ball.model.js";
import { ChatMessageModel } from "../models/chat-message.model.js";
import { CommentaryModel } from "../models/commentary.model.js";
import { UserModel } from "../models/user.model.js";
import { env } from "../config/env.js";
import { clearEventClaimsForTests } from "../realtime/event-claims.js";
import { publishChatEvent } from "../realtime/event-publisher.js";
import { matchStream, type MatchStreamEvent } from "../realtime/match-stream.js";
import { startMongoEventBridge } from "../realtime/mongo-event-bridge.js";
import type { ChatEvent } from "../realtime/protocol.js";

class FakeStream extends EventEmitter {
  close = vi.fn().mockResolvedValue(undefined);
}

let ballStream: FakeStream;
let chatStream: FakeStream;
let commentaryStream: FakeStream;
const originalBridgeFlag = env.MONGO_EVENT_BRIDGE;

function subscribe(matchId: string) {
  const events: MatchStreamEvent[] = [];
  const unsubscribe = matchStream.subscribe(matchId, (event) => events.push(event));
  return { events, unsubscribe };
}

beforeEach(() => {
  vi.clearAllMocks();
  env.MONGO_EVENT_BRIDGE = false;
  clearEventClaimsForTests();
  ballStream = new FakeStream();
  chatStream = new FakeStream();
  commentaryStream = new FakeStream();
  (BallModel.watch as ReturnType<typeof vi.fn>).mockReturnValue(ballStream);
  (ChatMessageModel.watch as ReturnType<typeof vi.fn>).mockReturnValue(chatStream);
  (CommentaryModel.watch as ReturnType<typeof vi.fn>).mockReturnValue(
    commentaryStream,
  );
});

afterEach(() => {
  env.MONGO_EVENT_BRIDGE = originalBridgeFlag;
  clearEventClaimsForTests();
});

describe("startMongoEventBridge", () => {
  it("republishes persisted balls and completed commentary", () => {
    const { events, unsubscribe } = subscribe("bridge-test");
    const bridge = startMongoEventBridge();

    ballStream.emit("change", {
      operationType: "insert",
      fullDocument: {
        matchId: "bridge-test",
        seq: 7,
        timestamp: new Date("2026-01-01T00:00:07.000Z"),
      },
    });
    commentaryStream.emit("change", {
      operationType: "insert",
      fullDocument: {
        matchId: "bridge-test",
        seq: 7,
        status: "failed",
        text: "",
      },
    });
    commentaryStream.emit("change", {
      operationType: "update",
      fullDocument: {
        matchId: "bridge-test",
        seq: 7,
        status: "completed",
        text: "Driven for four!",
        provider: "gemini",
        createdAt: new Date("2026-01-01T00:00:08.000Z"),
      },
    });

    expect(events).toEqual([
      expect.objectContaining({
        type: "ball",
        ball: expect.objectContaining({ matchId: "bridge-test", seq: 7 }),
      }),
      {
        type: "commentary",
        event: {
          type: "commentary",
          matchId: "bridge-test",
          seq: 7,
          data: {
            text: "Driven for four!",
            provider: "gemini",
            createdAt: "2026-01-01T00:00:08.000Z",
          },
        },
      },
    ]);
    unsubscribe();
    void bridge.stop();
  });

  it("resolves approved chat authors asynchronously", async () => {
    (UserModel.findById as ReturnType<typeof vi.fn>).mockReturnValue({
      select: vi.fn().mockReturnValue({
        lean: vi.fn().mockResolvedValue({ name: "Cricket Fan" }),
      }),
    });
    const { events, unsubscribe } = subscribe("bridge-test");
    const bridge = startMongoEventBridge();

    chatStream.emit("change", {
      operationType: "insert",
      fullDocument: {
        _id: "message-1",
        matchId: "bridge-test",
        userId: "user-1",
        text: "What a shot!",
        createdAt: new Date("2026-01-01T00:00:09.000Z"),
      },
    });

    await vi.waitFor(() => {
      expect(events).toEqual([
        {
          type: "chat",
          event: {
            type: "chat",
            matchId: "bridge-test",
            data: {
              id: "message-1",
              user: { id: "user-1", name: "Cricket Fan" },
              text: "What a shot!",
              createdAt: "2026-01-01T00:00:09.000Z",
            },
          },
        },
      ]);
    });
    unsubscribe();
    await bridge.stop();
  });

  it("publishes each local event once when the bridge also observes it", async () => {
    env.MONGO_EVENT_BRIDGE = true;
    clearEventClaimsForTests();
    (UserModel.findById as ReturnType<typeof vi.fn>).mockReturnValue({
      select: vi.fn().mockReturnValue({
        lean: vi.fn().mockResolvedValue({ name: "Cricket Fan" }),
      }),
    });
    const { events, unsubscribe } = subscribe("bridge-test");
    const bridge = startMongoEventBridge();
    const event: ChatEvent = {
      type: "chat",
      matchId: "bridge-test",
      data: {
        id: "local-message",
        user: { id: "user-1", name: "Cricket Fan" },
        text: "Local event",
        createdAt: "2026-01-01T00:00:10.000Z",
      },
    };

    publishChatEvent(event);
    chatStream.emit("change", {
      operationType: "insert",
      fullDocument: {
        _id: "local-message",
        matchId: "bridge-test",
        userId: "user-1",
        text: "Local event",
        createdAt: new Date("2026-01-01T00:00:10.000Z"),
      },
    });
    chatStream.emit("change", {
      operationType: "insert",
      fullDocument: {
        _id: "remote-message",
        matchId: "bridge-test",
        userId: "user-1",
        text: "Remote event",
        createdAt: new Date("2026-01-01T00:00:11.000Z"),
      },
    });

    await vi.waitFor(() => {
      expect(events).toHaveLength(2);
    });
    expect(events.map((event) => event.type)).toEqual(["chat", "chat"]);
    unsubscribe();
    await bridge.stop();
  });

  it("closes all change streams on stop", async () => {
    const bridge = startMongoEventBridge();
    await bridge.stop();

    expect(ballStream.close).toHaveBeenCalledTimes(1);
    expect(chatStream.close).toHaveBeenCalledTimes(1);
    expect(commentaryStream.close).toHaveBeenCalledTimes(1);
  });
});
