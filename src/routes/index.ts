import { Router } from "express";
import { adminRouter } from "../modules/admin/admin.routes.js";
import { askRouter } from "../modules/ask/ask.routes.js";
import { authRouter } from "../modules/auth/auth.routes.js";
import { chatRouter } from "../modules/chat/chat.routes.js";
import { commentaryRouter } from "../modules/commentary/commentary.routes.js";
import { leaderboardRouter } from "../modules/leaderboard/leaderboard.routes.js";
import { matchRouter } from "../modules/matches/match.routes.js";
import { predictionRouter } from "../modules/predictions/prediction.routes.js";
import { healthRouter } from "./health.routes.js";

export const apiRouter = Router();

apiRouter.use(healthRouter);
apiRouter.use("/auth", authRouter);
apiRouter.use("/admin", adminRouter);
apiRouter.use("/matches", matchRouter);
apiRouter.use("/matches", predictionRouter);
apiRouter.use("/matches", leaderboardRouter);
apiRouter.use("/matches", chatRouter);
apiRouter.use("/matches", askRouter);
apiRouter.use("/matches", commentaryRouter);
