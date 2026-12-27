import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../models/match.model.js", () => ({
  MatchModel: {
    findById: vi.fn(),
  },
}));

vi.mock("../models/ball.model.js", () => ({
  BallModel: {
    find: vi.fn(),
  },
}));

import { BallModel } from "../models/ball.model.js";
import { MatchModel } from "../models/match.model.js";
import {
  publishChatEvent,
  publishCommentaryEvent,
} from "../realtime/event-publisher.js";
import type {
  ChatEvent,
  CommentaryEvent,
  RealtimeEvent,
} from "../realtime/protocol.js";
import {
  ReplayCoordinator,
  type ReplayCoordinatorOptions,
} from "../realtime/replay-coordinator.js";
import { WebSocket } from "ws";

const matchModel = MatchModel as unknown as {
  findById: ReturnType<typeof vi.fn>;
};
const ballModel = BallModel as unknown as {
  find: ReturnType<typeof vi.fn>;
};

const CHAT_EVENT: ChatEvent = {
  type: "chat",
  matchId: "demo",
  data: {
    id: "message-1",
    user: { id: "user-1", name: "Cricket Fan" },
    text: "What a fantastic six!",
    createdAt: "2026-12-22T12:00:00.000Z",
  },
};

const COMMENTARY_EVENT: CommentaryEvent = {
  type: "commentary",
  matchId: "demo",
  seq: 1,
  data: {
    text: "Tejas Naik to Aarav Mehta, driven away for four!",
    provider: "local",
    createdAt: "2026-12-22T12:00:00.000Z",
  },
};

interface FakeSocket {
  readyState: number;
  bufferedAmount: number;
  sent: RealtimeEvent[];
  closed: { code: number; reason: string } | null;
  send: (
    payload: string,
    callback?: (error?: Error) => void,
  ) => void;
  close: (code: number, reason: string) => void;
}

function makeFakeSocket(): FakeSocket {
  return {
    readyState: WebSocket.OPEN,
    bufferedAmount: 0,
    sent: [],
    closed: null,
    send(payload, callback) {
      this.sent.push(JSON.parse(payload) as RealtimeEvent);
      callback?.();
    },
    close(code, reason) {
      this.closed = { code, reason };
    },
  };
}

function mockHighWater(nextSeq: number) {
  matchModel.findById.mockReturnValue({
    select: vi.fn().mockReturnValue({
      lean: vi.fn().mockResolvedValue({ nextSeq }),
    }),
  });
}

function ballQueryReturning(balls: unknown[]) {
  const lean = vi.fn().mockResolvedValue(balls);
  const limit = vi.fn().mockReturnValue({ lean });
  const sort = vi.fn().mockReturnValue({ limit });
  return { sort, limit, lean };
}

function makeCoordinator(
  socket: FakeSocket,
  since: number,
  options: ReplayCoordinatorOptions = {},
) {
  return new ReplayCoordinator(
    socket as unknown as WebSocket,
    "demo",
    since,
    options,
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  mockHighWater(1);
  ballModel.find.mockReturnValue(ballQueryReturning([]));
});

afterEach(() => {
  vi.useRealTimers();
});

describe("ReplayCoordinator chat events", () => {
  it("delivers live chat events after replay completes", async () => {
    const socket = makeFakeSocket();
    const coordinator = makeCoordinator(socket, 0);
    await coordinator.start();

    publishChatEvent(CHAT_EVENT);
    await vi.waitFor(() => {
      expect(socket.sent).toEqual([CHAT_EVENT]);
    });
    expect(socket.closed).toBeNull();
    coordinator.dispose();
  });

  it("buffers chat events during ball replay and flushes them after the ball", async () => {
    mockHighWater(2);
    let releaseReplay!: () => void;
    const replayGate = new Promise<void>((resolve) => {
      releaseReplay = resolve;
    });
    let firstQuery = true;
    ballModel.find.mockImplementation(() => {
      const query = makeQuery(
        Promise.resolve([
          {
            matchId: "demo",
            seq: 1,
            innings: 1,
            overIndex: 0,
            deliveryInOver: 1,
            batterId: "b",
            nonStrikerId: "ns",
            bowlerId: "bowl",
            batterRuns: 4,
            extras: 0,
            totalRuns: 4,
            extraType: null,
            isLegalDelivery: true,
            isWicket: false,
            wicketType: null,
            dismissedPlayerId: null,
            generation: 1,
            timestamp: new Date("2026-01-01T00:00:01.000Z"),
          },
        ]),
      );
      if (!firstQuery) return query;
      firstQuery = false;
      return {
        sort: vi.fn(() => ({
          limit: vi.fn(() => ({
            lean: vi.fn(() => replayGate.then(() => query.sort().limit().lean())),
          })),
        })),
      };
    });

    const socket = makeFakeSocket();
    const coordinator = makeCoordinator(socket, 0);
    const startPromise = coordinator.start();
    await vi.waitFor(() => {
      expect(ballModel.find).toHaveBeenCalled();
    });

    publishChatEvent(CHAT_EVENT);
    expect(socket.sent).toEqual([]);

    releaseReplay();
    await startPromise;

    expect(socket.sent.map((event) => event.type)).toEqual(["ball", "chat"]);
    expect(socket.sent[1]).toEqual(CHAT_EVENT);
    coordinator.dispose();
  });

  it("counts buffered chat events toward the combined queue limit", async () => {
    const socket = makeFakeSocket();
    const coordinator = makeCoordinator(socket, 0, { queueLimit: 2 });
    await coordinator.start();

    // Hold the socket busy by never invoking the first send callback.
    socket.send = function (payload, _callback) {
      this.sent.push(JSON.parse(payload) as RealtimeEvent);
    };
    publishChatEvent(CHAT_EVENT);
    publishChatEvent(CHAT_EVENT);
    publishChatEvent(CHAT_EVENT);
    publishChatEvent(CHAT_EVENT);

    await vi.waitFor(() => {
      expect(socket.closed).toEqual({ code: 1013, reason: "buffer_overflow" });
    });
    coordinator.dispose();
  });
});

describe("ReplayCoordinator commentary events", () => {
  it("delivers asynchronous commentary as a separate live event after replay", async () => {
    const socket = makeFakeSocket();
    const coordinator = makeCoordinator(socket, 0);
    await coordinator.start();

    publishCommentaryEvent(COMMENTARY_EVENT);
    await vi.waitFor(() => {
      expect(socket.sent).toEqual([COMMENTARY_EVENT]);
    });
    expect(socket.closed).toBeNull();
    coordinator.dispose();
  });

  it("buffers commentary during replay and flushes it after replayed balls", async () => {
    mockHighWater(2);
    let releaseReplay!: () => void;
    const replayGate = new Promise<void>((resolve) => {
      releaseReplay = resolve;
    });
    let firstQuery = true;
    const replayBall = {
      matchId: "demo",
      seq: 1,
      innings: 1,
      overIndex: 0,
      deliveryInOver: 1,
      batterId: "b",
      nonStrikerId: "ns",
      bowlerId: "bowl",
      batterRuns: 4,
      extras: 0,
      totalRuns: 4,
      extraType: null,
      isLegalDelivery: true,
      isWicket: false,
      wicketType: null,
      dismissedPlayerId: null,
      generation: 1,
      timestamp: new Date("2026-01-01T00:00:01.000Z"),
    };
    ballModel.find.mockImplementation(() => {
      const query = makeQuery(Promise.resolve([replayBall]));
      if (!firstQuery) return query;
      firstQuery = false;
      return {
        sort: vi.fn(() => ({
          limit: vi.fn(() => ({
            lean: vi.fn(() => replayGate.then(() => query.sort().limit().lean())),
          })),
        })),
      };
    });

    const socket = makeFakeSocket();
    const coordinator = makeCoordinator(socket, 0);
    const startPromise = coordinator.start();
    await vi.waitFor(() => {
      expect(ballModel.find).toHaveBeenCalled();
    });

    publishCommentaryEvent(COMMENTARY_EVENT);
    expect(socket.sent).toEqual([]);

    releaseReplay();
    await startPromise;

    expect(socket.sent.map((event) => event.type)).toEqual([
      "ball",
      "commentary",
    ]);
    expect(socket.sent[1]).toEqual(COMMENTARY_EVENT);
    coordinator.dispose();
  });

  it("counts buffered commentary toward the combined queue limit", async () => {
    const socket = makeFakeSocket();
    const coordinator = makeCoordinator(socket, 0, { queueLimit: 2 });
    await coordinator.start();

    socket.send = function (payload, _callback) {
      this.sent.push(JSON.parse(payload) as RealtimeEvent);
    };
    publishCommentaryEvent(COMMENTARY_EVENT);
    publishCommentaryEvent(COMMENTARY_EVENT);
    publishCommentaryEvent(COMMENTARY_EVENT);
    publishCommentaryEvent(COMMENTARY_EVENT);

    await vi.waitFor(() => {
      expect(socket.closed).toEqual({ code: 1013, reason: "buffer_overflow" });
    });
    coordinator.dispose();
  });
});

function makeQuery(result: Promise<unknown>) {
  return {
    sort: vi.fn(() => ({
      limit: vi.fn(() => ({
        lean: vi.fn(() => result),
      })),
    })),
  };
}
