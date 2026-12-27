import type { Ball } from "../models/ball.model.js";
import { BallModel } from "../models/ball.model.js";
import { ChatMessageModel } from "../models/chat-message.model.js";
import { CommentaryModel } from "../models/commentary.model.js";
import { UserModel } from "../models/user.model.js";
import { logger } from "../config/logger.js";
import { claimBridgeEvent } from "./event-claims.js";
import { matchStream } from "./match-stream.js";
import type { ChatEvent, CommentaryEvent } from "./protocol.js";

interface ChangeStreamLike {
  on(event: "change", listener: (change: ChangeDocument) => void): unknown;
  on(event: "error", listener: (error: unknown) => void): unknown;
  close(): Promise<void>;
}

interface ChangeDocument {
  operationType?: string;
  fullDocument?: Record<string, unknown> | null;
}

export interface MongoEventBridgeHandle {
  stop: () => Promise<void>;
}

const RECONNECT_DELAY_MS = 1000;

function toIsoDate(value: unknown, fallback: Date): string {
  const date =
    value instanceof Date
      ? value
      : typeof value === "string" || typeof value === "number"
        ? new Date(value)
        : fallback;
  return Number.isNaN(date.getTime()) ? fallback.toISOString() : date.toISOString();
}

function toDate(value: unknown, fallback: Date): Date {
  const date =
    value instanceof Date
      ? value
      : typeof value === "string" || typeof value === "number"
        ? new Date(value)
        : fallback;
  return Number.isNaN(date.getTime()) ? fallback : date;
}

export function startMongoEventBridge(): MongoEventBridgeHandle {
  let stopped = false;
  let reconnectTimer: NodeJS.Timeout | undefined;
  let streams: ChangeStreamLike[] = [];
  let chatQueue: Promise<void> = Promise.resolve();

  const emitChat = async (doc: Record<string, unknown>): Promise<void> => {
    const id = doc._id === undefined ? "" : String(doc._id);
    const matchId = typeof doc.matchId === "string" ? doc.matchId : "";
    const text = typeof doc.text === "string" ? doc.text : "";
    if (!id || !matchId || !text) return;
    if (!claimBridgeEvent(`chat:${id}`)) return;

    const user = doc.userId
      ? await UserModel.findById(doc.userId).select("name").lean()
      : null;
    if (!user || typeof user.name !== "string") return;

    const event: ChatEvent = {
      type: "chat",
      matchId,
      data: {
        id,
        user: { id: String(doc.userId), name: user.name },
        text,
        createdAt: toIsoDate(doc.createdAt, new Date()),
      },
    };
    matchStream.publishChat(event);
  };

  const handleBall = (change: ChangeDocument): void => {
    if (change.operationType !== "insert" || !change.fullDocument) return;
    const ball = change.fullDocument as unknown as Ball;
    if (
      typeof ball.matchId !== "string" ||
      typeof ball.seq !== "number" ||
      !Number.isInteger(ball.seq)
    ) {
      return;
    }
    if (!claimBridgeEvent(`ball:${ball.matchId}:${ball.seq}`)) return;
    matchStream.publish(ball);
  };

  const handleChat = (change: ChangeDocument): void => {
    if (change.operationType !== "insert" || !change.fullDocument) return;
    const doc = change.fullDocument;
    chatQueue = chatQueue
      .then(() => emitChat(doc))
      .catch((error) => {
        logger.error({ err: error }, "Mongo event bridge failed to emit chat");
      });
  };

  const handleCommentary = (change: ChangeDocument): void => {
    if (
      change.operationType !== "insert" &&
      change.operationType !== "update" &&
      change.operationType !== "replace"
    ) {
      return;
    }
    const doc = change.fullDocument;
    if (!doc || doc.status !== "completed") return;
    const matchId = typeof doc.matchId === "string" ? doc.matchId : "";
    const seq = typeof doc.seq === "number" ? doc.seq : null;
    const text = typeof doc.text === "string" ? doc.text : "";
    const provider = typeof doc.provider === "string" ? doc.provider : "";
    if (!matchId || seq === null || !text || !provider) return;
    if (!claimBridgeEvent(`commentary:${matchId}:${seq}`)) return;

    const event: CommentaryEvent = {
      type: "commentary",
      matchId,
      seq,
      data: {
        text,
        provider,
        createdAt: toIsoDate(doc.createdAt, new Date()),
      },
    };
    matchStream.publishCommentary(event);
  };

  const closeStreams = async (): Promise<void> => {
    const active = streams;
    streams = [];
    await Promise.all(
      active.map(async (stream) => {
        try {
          await stream.close();
        } catch (error) {
          logger.debug({ err: error }, "Mongo event bridge stream close failed");
        }
      }),
    );
  };

  const scheduleReconnect = (): void => {
    if (stopped || reconnectTimer) return;
    reconnectTimer = setTimeout(() => {
      reconnectTimer = undefined;
      void closeStreams().then(openStreams);
    }, RECONNECT_DELAY_MS);
    reconnectTimer.unref?.();
  };

  const openStreams = (): void => {
    if (stopped) return;
    try {
      const ballStream = BallModel.watch([
        { $match: { operationType: "insert" } },
      ]) as unknown as ChangeStreamLike;
      const chatStream = ChatMessageModel.watch([
        { $match: { operationType: "insert" } },
      ]) as unknown as ChangeStreamLike;
      const commentaryStream = CommentaryModel.watch(
        [
          {
            $match: {
              operationType: { $in: ["insert", "update", "replace"] },
            },
          },
        ],
        { fullDocument: "updateLookup" },
      ) as unknown as ChangeStreamLike;
      streams = [ballStream, chatStream, commentaryStream];

      ballStream.on("change", handleBall);
      chatStream.on("change", handleChat);
      commentaryStream.on("change", handleCommentary);
      for (const stream of streams) {
        stream.on("error", (error) => {
          logger.warn({ err: error }, "Mongo event bridge stream error");
          scheduleReconnect();
        });
      }
      logger.info("Mongo event bridge started");
    } catch (error) {
      logger.warn({ err: error }, "Mongo event bridge unavailable; retrying");
      scheduleReconnect();
    }
  };

  openStreams();

  return {
    stop: async () => {
      stopped = true;
      if (reconnectTimer) {
        clearTimeout(reconnectTimer);
        reconnectTimer = undefined;
      }
      await closeStreams();
      await chatQueue;
    },
  };
}
