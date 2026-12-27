import { createServer } from "node:http";
import { createApp } from "./app.js";
import { closeDatabase, connectDatabase } from "./config/database.js";
import { env } from "./config/env.js";
import { logger } from "./config/logger.js";
import {
  startCommentaryWorker,
  type CommentaryWorkerHandle,
} from "./jobs/commentary.worker.js";
import { ensureDemoMatch } from "./modules/simulator/simulator.service.js";
import {
  startDemoSimulator,
  type SimulatorHandle,
} from "./modules/simulator/simulator.bootstrap.js";


import {
  startMongoEventBridge,
  type MongoEventBridgeHandle,
} from "./realtime/mongo-event-bridge.js";
import { attachWebSocketServer } from "./realtime/websocket-server.js";

async function start(): Promise<void> {
  let databaseReady = false;
  try {
    await connectDatabase();
    databaseReady = true;
  } catch (error) {
    logger.error({ err: error }, "Database connection failed");
  }

  let simulatorHandle: SimulatorHandle | undefined;
  let commentaryHandle: CommentaryWorkerHandle | undefined;
  let eventBridge: MongoEventBridgeHandle | undefined;
  if (databaseReady) {
    if (env.MONGO_EVENT_BRIDGE) {
      try {
        eventBridge = startMongoEventBridge();
      } catch (error) {
        logger.error({ err: error }, "Failed to start Mongo event bridge");
      }
    }
    if (env.RUN_COMMENTARY_WORKER) {
      try {
        commentaryHandle = startCommentaryWorker();
      } catch (error) {
        logger.error({ err: error }, "Failed to start commentary worker");
      }
    }
    try {
      await ensureDemoMatch();
    } catch (error) {
      logger.error({ err: error }, "Failed to bootstrap demo match");
    }
    if (env.RUN_SIMULATOR_WORKER && env.SIMULATOR_ENABLED) {
      try {
        simulatorHandle = await startDemoSimulator();
      } catch (error) {
        logger.error({ err: error }, "Failed to start demo simulator");
      }
    }
  }

  const server = createServer(createApp());
  const webSocketService = attachWebSocketServer(server, {
    enablePresence: true,
    presenceDebounceMs: 500,
  });
  server.listen(env.PORT, () => {
    logger.info({ port: env.PORT }, "Server started");
  });

  let shuttingDown = false;
  const shutdown = (signal: string): void => {
    if (shuttingDown) return;
    shuttingDown = true;
    logger.info({ signal }, "Shutting down");

    void (async () => {
      const serverClosed = new Promise<void>((resolve) => {
        server.close(() => resolve());
      });

      try {
        await simulatorHandle?.stop();
      } catch (error) {
        logger.warn({ err: error }, "Failed to stop demo simulator cleanly");
      }

      try {
        await commentaryHandle?.stop();
      } catch (error) {
        logger.warn({ err: error }, "Failed to stop commentary worker cleanly");
      }

      try {
        await eventBridge?.stop();
      } catch (error) {
        logger.warn({ err: error }, "Failed to stop Mongo event bridge cleanly");
      }

      try {
        await webSocketService.close();
      } catch (error) {
        logger.warn({ err: error }, "Failed to close WebSocket service cleanly");
      }

      await serverClosed;
      await closeDatabase();
      process.exit(0);
    })();
  };

  process.on("SIGTERM", () => shutdown("SIGTERM"));
  process.on("SIGINT", () => shutdown("SIGINT"));
}

start().catch((error) => {
  logger.fatal({ err: error }, "Failed to start server");
  process.exit(1);
});
