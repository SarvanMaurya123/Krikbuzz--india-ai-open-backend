import { env } from "../../config/env.js";
import { logger } from "../../config/logger.js";
import { enqueueBallCommentary } from "../../jobs/commentary.worker.js";
import { handleCommittedDeliveryForPredictions } from "../predictions/prediction.service.js";
import { DEMO_MATCH_ID } from "./demo-match.js";
import { ensureDemoMatch } from "./simulator.service.js";
import { SimulatorWorker } from "./simulator.worker.js";

export interface SimulatorHandle {
  stop: () => Promise<void>;
}

export async function startDemoSimulator(): Promise<SimulatorHandle> {
  await ensureDemoMatch();

  const intervalMs = Math.min(env.SIMULATOR_INTERVAL_MS, 3000);
  const worker = new SimulatorWorker({
    matchId: DEMO_MATCH_ID,
    intervalMs,
    leaseTtlMs: env.SIMULATOR_LEASE_TTL_MS,
    afterCommit: async (ball, next) => {
      try {
        await handleCommittedDeliveryForPredictions(ball, next);
      } catch (error) {
        logger.error(
          { err: error, matchId: ball.matchId, seq: ball.seq },
          "Post-commit prediction handling failed",
        );
      }
      try {
        await enqueueBallCommentary(ball);
      } catch (error) {
        logger.error(
          { err: error, matchId: ball.matchId, seq: ball.seq },
          "Failed to enqueue ball commentary",
        );
      }
    },
  });

  worker.start();
  logger.info(
    { matchId: DEMO_MATCH_ID, intervalMs },
    "Demo simulator started",
  );

  return {
    stop: () => worker.stop(),
  };
}
