import { createServer, type Server as HttpServer } from "node:http";
import type { AddressInfo } from "node:net";
import { WebSocket } from "ws";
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

import { BallModel, type Ball } from "../models/ball.model.js";
import { MatchModel } from "../models/match.model.js";
import { publishBallEvent } from "../realtime/event-publisher.js";
import { matchStream } from "../realtime/match-stream.js";
import type { BallEvent } from "../realtime/protocol.js";
import {
  attachWebSocketServer,
  type WebSocketService,
} from "../realtime/websocket-server.js";

const matchModel = MatchModel as unknown as {
  findById: ReturnType<typeof vi.fn>;
};

const ballModel = BallModel as unknown as {
  find: ReturnType<typeof vi.fn>;
};

interface BallQuery {
  matchId?: string;
  seq?: number | Record<string, number>;
}

type BallQueryHandler = (
  query: BallQuery,
  limit: number,
) => Promise<Ball[]>;

interface TestClient {
  ws: WebSocket;
  messages: BallEvent[];
  closeInfo: { code: number; reason: string } | null;
}

interface TestContext {
  server: HttpServer;
  realtime: WebSocketService;
  port: number;
  clients: TestClient[];
}

let ballStore: Ball[] = [];
let ballQueryHandler: BallQueryHandler;
let ctx: TestContext;

function makeBall(seq: number, overrides: Partial<Ball> = {}): Ball {
  return {
    matchId: "demo",
    seq,
    innings: 1,
    overIndex: 0,
    deliveryInOver: seq,
    batterId: "batter-1",
    nonStrikerId: "batter-2",
    bowlerId: "bowler-1",
    batterRuns: 4,
    extras: 0,
    totalRuns: 4,
    extraType: null,
    isLegalDelivery: true,
    isWicket: false,
    wicketType: null,
    dismissedPlayerId: null,
    generation: 1,
    timestamp: new Date(
      `2026-01-01T00:00:${String(seq).padStart(2, "0")}.000Z`,
    ),
    ...overrides,
  };
}

function matchesSeq(seq: number, condition: BallQuery["seq"]): boolean {
  if (condition === undefined) return true;
  if (typeof condition === "number") return seq === condition;
  if (condition.$gt !== undefined && !(seq > condition.$gt)) return false;
  if (condition.$gte !== undefined && !(seq >= condition.$gte)) return false;
  if (condition.$lt !== undefined && !(seq < condition.$lt)) return false;
  if (condition.$lte !== undefined && !(seq <= condition.$lte)) return false;
  return true;
}

function defaultBallQuery(query: BallQuery, limit: number): Promise<Ball[]> {
  const results = ballStore
    .filter(
      (ball) =>
        ball.matchId === query.matchId && matchesSeq(ball.seq, query.seq),
    )
    .sort((a, b) => a.seq - b.seq)
    .slice(0, limit);

  return Promise.resolve(results);
}

function installBallQueryMock(): void {
  ballModel.find.mockImplementation((query: BallQuery) => ({
    sort: vi.fn().mockReturnValue({
      limit: vi.fn().mockImplementation((limit: number) => ({
        lean: vi.fn().mockImplementation(() => ballQueryHandler(query, limit)),
      })),
    }),
  }));
}

function mockMatchHighWater(nextSeq: number | null): void {
  matchModel.findById.mockImplementation(() => ({
    select: vi.fn().mockReturnValue({
      lean: vi
        .fn()
        .mockResolvedValue(nextSeq === null ? null : { nextSeq }),
    }),
  }));
}

function openClient(
  pathAndQuery = "/ws?matchId=demo&since=0",
): TestClient {
  const ws = new WebSocket(`ws://127.0.0.1:${ctx.port}${pathAndQuery}`);
  const client: TestClient = { ws, messages: [], closeInfo: null };
  ctx.clients.push(client);

  ws.on("message", (data) => {
    client.messages.push(JSON.parse(data.toString()) as BallEvent);
  });
  ws.on("close", (code, reason) => {
    client.closeInfo = { code, reason: reason.toString() };
  });

  return client;
}

function waitForOpen(ws: WebSocket): Promise<void> {
  if (ws.readyState === WebSocket.OPEN) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const onOpen = (): void => {
      cleanup();
      resolve();
    };
    const onError = (error: Error): void => {
      cleanup();
      reject(error);
    };
    const cleanup = (): void => {
      ws.off("open", onOpen);
      ws.off("error", onError);
    };
    ws.once("open", onOpen);
    ws.once("error", onError);
  });
}

function waitForCount(
  client: TestClient,
  count: number,
  timeoutMs = 2000,
): Promise<void> {
  return new Promise((resolve, reject) => {
    const check = (): void => {
      if (client.messages.length >= count) {
        cleanup();
        resolve();
      }
    };
    const cleanup = (): void => {
      clearTimeout(timer);
      client.ws.off("message", check);
    };
    const timer = setTimeout(() => {
      cleanup();
      reject(
        new Error(
          `Timed out waiting for ${count} messages; got ${client.messages.length}`,
        ),
      );
    }, timeoutMs);

    client.ws.on("message", check);
    check();
  });
}

function waitForClose(
  client: TestClient,
  timeoutMs = 2000,
): Promise<{ code: number; reason: string }> {
  return new Promise((resolve, reject) => {
    if (client.closeInfo) {
      resolve(client.closeInfo);
      return;
    }

    const onClose = (): void => {
      clearTimeout(timer);
      if (client.closeInfo) resolve(client.closeInfo);
    };
    const timer = setTimeout(() => {
      client.ws.off("close", onClose);
      reject(new Error("Timed out waiting for WebSocket close"));
    }, timeoutMs);

    client.ws.on("close", onClose);
  });
}

beforeEach(async () => {
  vi.clearAllMocks();
  ballStore = [];
  ballQueryHandler = defaultBallQuery;
  installBallQueryMock();
  mockMatchHighWater(1);

  const server = createServer();
  const realtime = attachWebSocketServer(server, {
    pageSize: 2,
    queueLimit: 2,
  });
  await new Promise<void>((resolve) => {
    server.listen(0, "127.0.0.1", resolve);
  });
  const port = (server.address() as AddressInfo).port;
  ctx = { server, realtime, port, clients: [] };
});

afterEach(async () => {
  for (const client of ctx.clients) {
    try {
      client.ws.terminate();
    } catch {
      // ignore
    }
  }
  await ctx.realtime.close();
  await new Promise<void>((resolve) => {
    ctx.server.close(() => resolve());
  });
});

describe("WebSocket /ws replay", () => {
  it("replays durable balls after since in ascending order with the event shape", async () => {
    ballStore = [makeBall(1), makeBall(2), makeBall(3)];
    mockMatchHighWater(4);

    const client = openClient("/ws?matchId=demo&since=0");
    await waitForOpen(client.ws);
    await waitForCount(client, 3);

    expect(client.messages.map((event) => event.seq)).toEqual([1, 2, 3]);
    expect(client.messages[0]).toMatchObject({
      type: "ball",
      seq: 1,
      matchId: "demo",
      data: {
        innings: 1,
        over: 0,
        overIndex: 0,
        deliveryInOver: 1,
        batterId: "batter-1",
        nonStrikerId: "batter-2",
        bowlerId: "bowler-1",
        batterRuns: 4,
        extras: 0,
        totalRuns: 4,
        extraType: null,
        isLegalDelivery: true,
        isWicket: false,
        generation: 1,
        timestamp: "2026-01-01T00:00:01.000Z",
      },
    });
  });

  it("honors since and pages through committed history", async () => {
    ballStore = [makeBall(1), makeBall(2), makeBall(3), makeBall(4), makeBall(5)];
    mockMatchHighWater(6);

    const client = openClient("/ws?matchId=demo&since=2");
    await waitForOpen(client.ws);
    await waitForCount(client, 3);

    expect(client.messages.map((event) => event.seq)).toEqual([3, 4, 5]);
    expect(ballModel.find).toHaveBeenCalledTimes(2);
  });

  it("subscribes before the high-water read and buffers live events until replay completes", async () => {
    ballStore = [makeBall(1), makeBall(2), makeBall(3)];
    mockMatchHighWater(4);

    let signalStarted!: () => void;
    const replayStarted = new Promise<void>((resolve) => {
      signalStarted = resolve;
    });
    let releaseReplay!: () => void;
    let delayFirstQuery = true;
    ballQueryHandler = (query, limit) => {
      if (!delayFirstQuery) return defaultBallQuery(query, limit);
      delayFirstQuery = false;
      signalStarted();
      return new Promise<Ball[]>((resolve) => {
        releaseReplay = () => {
          void defaultBallQuery(query, limit).then(resolve);
        };
      });
    };

    const client = openClient("/ws?matchId=demo&since=0");
    await replayStarted;

    publishBallEvent(makeBall(4));
    publishBallEvent(makeBall(4));
    releaseReplay();

    await waitForCount(client, 4);
    await new Promise((resolve) => setTimeout(resolve, 50));

    expect(client.messages.map((event) => event.seq)).toEqual([1, 2, 3, 4]);
  });

  it("recovers a missed live sequence from durable storage before the newer event", async () => {
    ballStore = [makeBall(1), makeBall(2), makeBall(3)];
    mockMatchHighWater(2);

    const client = openClient("/ws?matchId=demo&since=0");
    await waitForOpen(client.ws);
    await waitForCount(client, 1);
    expect(client.messages.map((event) => event.seq)).toEqual([1]);

    publishBallEvent(makeBall(3));

    await waitForCount(client, 3);
    expect(client.messages.map((event) => event.seq)).toEqual([1, 2, 3]);
  });

  it("closes unknown matches with 4404", async () => {
    mockMatchHighWater(null);

    const client = openClient("/ws?matchId=missing&since=0");
    const closed = await waitForClose(client);

    expect(closed).toEqual({
      code: 4404,
      reason: "match_not_found",
    });
    expect(client.messages).toEqual([]);
  });

  it("rejects invalid query parameters during the upgrade with HTTP 400", async () => {
    const statusCode = await new Promise<number | undefined>((resolve, reject) => {
      const ws = new WebSocket(
        `ws://127.0.0.1:${ctx.port}/ws?matchId=demo&since=-1`,
      );
      ctx.clients.push({
        ws,
        messages: [],
        closeInfo: null,
      });
      ws.on("unexpected-response", (_request, response) => {
        response.resume();
        const code = response.statusCode;
        ws.terminate();
        resolve(code);
      });
      ws.on("open", () => {
        reject(new Error("WebSocket handshake unexpectedly succeeded"));
      });
      ws.on("error", () => {
        // unexpected-response handles the rejection
      });
    });

    expect(statusCode).toBe(400);
  });

  it("delivers every live ball in order to 50 simultaneous clients within one second", async () => {
    mockMatchHighWater(1);

    const clients = Array.from({ length: 50 }, () =>
      openClient("/ws?matchId=demo&since=0"),
    );
    await Promise.all(clients.map((client) => waitForOpen(client.ws)));

    const waitStartedAt = Date.now();
    while (matchStream.subscriberCount("demo") < clients.length) {
      if (Date.now() - waitStartedAt > 2000) {
        throw new Error("Timed out waiting for all 50 clients to subscribe");
      }
      await new Promise((resolve) => setTimeout(resolve, 5));
    }

    for (let seq = 1; seq <= 5; seq += 1) {
      const publishedAt = Date.now();
      publishBallEvent(makeBall(seq));
      await Promise.all(
        clients.map((client) => waitForCount(client, seq)),
      );
      expect(Date.now() - publishedAt).toBeLessThan(1000);
    }

    for (const client of clients) {
      expect(client.messages.map((event) => event.seq)).toEqual([
        1, 2, 3, 4, 5,
      ]);
    }
  });

  it("rejects disallowed browser origins during the upgrade with HTTP 403", async () => {
    const statusCode = await new Promise<number | undefined>((resolve, reject) => {
      const ws = new WebSocket(
        `ws://127.0.0.1:${ctx.port}/ws?matchId=demo&since=0`,
        { origin: "https://realtime-test.invalid" },
      );
      ctx.clients.push({ ws, messages: [], closeInfo: null });
      ws.on("unexpected-response", (_request, response) => {
        response.resume();
        const code = response.statusCode;
        ws.terminate();
        resolve(code);
      });
      ws.on("open", () => {
        reject(new Error("WebSocket handshake unexpectedly succeeded"));
      });
      ws.on("error", () => {
        // unexpected-response handles the rejection
      });
    });

    expect(statusCode).toBe(403);
  });

  it("closes a slow replay client with a retryable buffer-overflow code", async () => {
    ballStore = [makeBall(1), makeBall(2), makeBall(3)];
    mockMatchHighWater(2);

    let signalStarted!: () => void;
    const replayStarted = new Promise<void>((resolve) => {
      signalStarted = resolve;
    });
    let releaseReplay: (() => void) | undefined;
    let delayFirstQuery = true;
    ballQueryHandler = (query, limit) => {
      if (!delayFirstQuery) return defaultBallQuery(query, limit);
      delayFirstQuery = false;
      signalStarted();
      return new Promise<Ball[]>((resolve) => {
        releaseReplay = () => {
          void defaultBallQuery(query, limit).then(resolve);
        };
      });
    };

    const client = openClient("/ws?matchId=demo&since=0");
    await replayStarted;

    publishBallEvent(makeBall(2));
    publishBallEvent(makeBall(3));
    publishBallEvent(makeBall(4));

    const closed = await waitForClose(client);
    expect(closed).toEqual({
      code: 1013,
      reason: "buffer_overflow",
    });

    releaseReplay?.();
  });
});
