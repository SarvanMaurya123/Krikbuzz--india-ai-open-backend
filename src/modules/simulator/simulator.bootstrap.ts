import { env } from "../../config/env.js";
import { logger } from "../../config/logger.js";
import { enqueueBallCommentary } from "../../jobs/commentary.worker.js";
import { generateAndPublishInningsSummary } from "../../jobs/innings-summary.worker.js";
import { publishLeaderboardEvent } from "../../realtime/event-publisher.js";
import { getLeaderboard } from "../leaderboard/leaderboard.service.js";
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
        if (ball.isLegalDelivery && next.legalBallsInOver === 0) {
          const leaderboard = await getLeaderboard(ball.matchId);
          publishLeaderboardEvent({
            type: "leaderboard",
            matchId: ball.matchId,
            data: {
              leaderboard: leaderboard.map((entry) => ({
                ...entry,
                updatedAt:
                  entry.updatedAt instanceof Date
                    ? entry.updatedAt.toISOString()
                    : String(entry.updatedAt),
              })),
            },
          });
        }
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
      if (
        next.currentInnings !== ball.innings ||
        next.generation !== ball.generation
      ) {
        try {
          await generateAndPublishInningsSummary(
            ball.matchId,
            ball.generation,
            ball.innings,
          );
        } catch (error) {
          logger.error(
            {
              err: error,
              matchId: ball.matchId,
              generation: ball.generation,
              innings: ball.innings,
            },
            "Failed to generate innings summary",
          );
        }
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
