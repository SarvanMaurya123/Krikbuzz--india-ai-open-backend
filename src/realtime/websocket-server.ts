import type { IncomingMessage, Server as HttpServer } from "node:http";
import type { Duplex } from "node:stream";
import { WebSocket, WebSocketServer } from "ws";
import { allowedOrigins } from "../config/env.js";
import { logger } from "../config/logger.js";
import { publishPresenceEvent } from "./event-publisher.js";
import { matchStream } from "./match-stream.js";
import {
  CLOSE_INTERNAL,
  CLOSE_RETRY_LATER,
  ReplayCoordinator,
  type ReplayCoordinatorOptions,
} from "./replay-coordinator.js";
import { parseWsQuery, WS_PATH, type ParsedWsQuery } from "./protocol.js";

export interface WebSocketServerOptions extends ReplayCoordinatorOptions {
  enablePresence?: boolean;
  presenceDebounceMs?: number;
}

export interface WebSocketService {
  wss: WebSocketServer;
  close: () => Promise<void>;
  clientCount: () => number;
}

function rejectUpgrade(
  socket: Duplex,
  statusCode: number,
  statusText: string,
): void {
  const body = JSON.stringify({
    error: {
      code:
        statusCode === 404
          ? "NOT_FOUND"
          : statusCode === 403
            ? "FORBIDDEN"
            : "VALIDATION_ERROR",
      message:
        statusCode === 404
          ? "Route not found"
          : statusCode === 403
            ? "Origin not allowed"
            : "Invalid WebSocket query parameters",
    },
  });

  try {
    socket.write(
      `HTTP/1.1 ${statusCode} ${statusText}\r\n` +
        "Connection: close\r\n" +
        "Content-Type: application/json\r\n" +
        `Content-Length: ${Buffer.byteLength(body)}\r\n\r\n` +
        body,
    );
  } finally {
    socket.destroy();
  }
}

export function attachWebSocketServer(
  server: HttpServer,
  options: WebSocketServerOptions = {},
): WebSocketService {
  const wss = new WebSocketServer({ noServer: true, maxPayload: 16 * 1024 });
  const coordinators = new Set<ReplayCoordinator>();
  const presenceTimers = new Map<string, NodeJS.Timeout>();
  const presenceEnabled = options.enablePresence === true;
  const presenceDebounceMs = Math.max(25, options.presenceDebounceMs ?? 500);

  const schedulePresenceBroadcast = (matchId: string): void => {
    if (!presenceEnabled) return;
    if (presenceTimers.has(matchId)) return;
    const timer = setTimeout(() => {
      presenceTimers.delete(matchId);
      publishPresenceEvent({
        type: "presence",
        matchId,
        data: { viewers: matchStream.subscriberCount(matchId) },
      });
    }, presenceDebounceMs);
    timer.unref?.();
    presenceTimers.set(matchId, timer);
  };

  wss.on("error", (error) => {
    logger.error({ err: error }, "WebSocket server error");
  });

  const handleUpgrade = (
    request: IncomingMessage,
    socket: Duplex,
    head: Buffer,
  ): void => {
    let url: URL;
    try {
      url = new URL(request.url ?? "/", "http://localhost");
    } catch {
      rejectUpgrade(socket, 400, "Bad Request");
      return;
    }

    if (url.pathname !== WS_PATH) {
      rejectUpgrade(socket, 404, "Not Found");
      return;
    }

    const origin = request.headers.origin;
    if (origin && !allowedOrigins.includes(origin)) {
      logger.warn({ origin, pathname: url.pathname }, "Rejected WebSocket origin");
      rejectUpgrade(socket, 403, "Forbidden");
      return;
    }

    let query: ParsedWsQuery;
    try {
      query = parseWsQuery(url.searchParams);
    } catch (error) {
      logger.warn(
        { err: error, pathname: url.pathname },
        "Rejected WebSocket connection",
      );
      rejectUpgrade(socket, 400, "Bad Request");
      return;
    }

    wss.handleUpgrade(request, socket, head, (ws) => {
      const coordinator = new ReplayCoordinator(
        ws,
        query.matchId,
        query.since,
        options,
      );
      coordinators.add(coordinator);

      ws.on("close", () => {
        coordinators.delete(coordinator);
        coordinator.dispose();
        schedulePresenceBroadcast(query.matchId);
      });

      ws.on("error", (error) => {
        logger.warn(
          { err: error, matchId: query.matchId },
          "WebSocket client error",
        );
        coordinator.close(CLOSE_INTERNAL, "socket_error");
      });

      void coordinator
        .start()
        .then(() => {
          schedulePresenceBroadcast(query.matchId);
        })
        .catch((error) => {
          logger.error(
            { err: error, matchId: query.matchId, since: query.since },
            "WebSocket replay failed",
          );
          coordinator.close(CLOSE_INTERNAL, "replay_failed");
        });
    });
  };

  server.on("upgrade", handleUpgrade);

  let closePromise: Promise<void> | undefined;
  const close = (): Promise<void> => {
    if (closePromise) return closePromise;
    closePromise = new Promise((resolve) => {
      server.off("upgrade", handleUpgrade);

      for (const timer of presenceTimers.values()) {
        clearTimeout(timer);
      }
      presenceTimers.clear();

      for (const coordinator of [...coordinators]) {
        coordinator.close(CLOSE_RETRY_LATER, "server_shutdown");
      }

      for (const client of wss.clients) {
        if (client.readyState === WebSocket.OPEN) {
          client.close(CLOSE_RETRY_LATER, "server_shutdown");
        } else {
          client.terminate();
        }
      }

      let settled = false;
      const finish = (): void => {
        if (settled) return;
        settled = true;
        clearTimeout(forceTimer);
        resolve();
      };

      const forceTimer = setTimeout(() => {
        for (const client of wss.clients) {
          client.terminate();
        }
        finish();
      }, 1000);
      forceTimer.unref?.();

      wss.close(finish);
    });
    return closePromise;
  };

  return {
    wss,
    close,
    clientCount: () => coordinators.size,
  };
}
