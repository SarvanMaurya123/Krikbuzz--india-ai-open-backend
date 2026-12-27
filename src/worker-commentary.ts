import { closeDatabase, connectDatabase } from "./config/database.js";
import { logger } from "./config/logger.js";
import { startCommentaryWorker } from "./jobs/commentary.worker.js";

async function start(): Promise<void> {
  await connectDatabase();
  const commentary = startCommentaryWorker();

  let shuttingDown = false;
  const shutdown = (signal: string): void => {
    if (shuttingDown) return;
    shuttingDown = true;
    logger.info({ signal }, "Commentary worker shutting down");
    void (async () => {
      try {
        await commentary.stop();
      } catch (error) {
        logger.warn({ err: error }, "Failed to stop commentary worker cleanly");
      }
      await closeDatabase();
      process.exit(0);
    })();
  };

  process.on("SIGTERM", () => shutdown("SIGTERM"));
  process.on("SIGINT", () => shutdown("SIGINT"));
}

start().catch((error) => {
  logger.fatal({ err: error }, "Commentary worker failed to start");
  process.exit(1);
});
