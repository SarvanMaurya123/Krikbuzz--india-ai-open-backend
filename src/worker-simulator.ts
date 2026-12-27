import { closeDatabase, connectDatabase } from "./config/database.js";
import { logger } from "./config/logger.js";
import { startDemoSimulator } from "./modules/simulator/simulator.bootstrap.js";

async function start(): Promise<void> {
  await connectDatabase();
  const simulator = await startDemoSimulator();

  let shuttingDown = false;
  const shutdown = (signal: string): void => {
    if (shuttingDown) return;
    shuttingDown = true;
    logger.info({ signal }, "Simulator worker shutting down");
    void (async () => {
      try {
        await simulator.stop();
      } catch (error) {
        logger.warn({ err: error }, "Failed to stop simulator cleanly");
      }
      await closeDatabase();
      process.exit(0);
    })();
  };

  process.on("SIGTERM", () => shutdown("SIGTERM"));
  process.on("SIGINT", () => shutdown("SIGINT"));
}

start().catch((error) => {
  logger.fatal({ err: error }, "Simulator worker failed to start");
  process.exit(1);
});
