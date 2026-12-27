import { Router, type Request } from "express";
import { env } from "../../config/env.js";
import { requireAuth } from "../../middleware/require-auth.js";
import { AppError } from "../../shared/errors/app-error.js";
import { consumeRateLimit } from "../chat/rate-limit.service.js";
import { REFRESH_TOKEN_COOKIE } from "./auth.constants.js";
import { clearAuthCookies, setAuthCookies } from "./auth.cookies.js";
import {
  getCurrentUser,
  login,
  logout,
  refreshSession,
  signup,
} from "./auth.service.js";
import { loginSchema, signupSchema } from "./auth.validation.js";

export const authRouter = Router();

async function enforceAuthRateLimit(
  scope: string,
  req: Request,
  detail: string,
): Promise<void> {
  const ip = req.ip ?? req.socket.remoteAddress ?? "unknown";
  const result = await consumeRateLimit(
    `krikbuzz:rate:${scope}:${ip}`,
    env.AUTH_RATE_LIMIT_COUNT,
    env.AUTH_RATE_LIMIT_WINDOW_MS,
  );
  if (!result.allowed) {
    throw new AppError(429, "RATE_LIMITED", detail, {
      "Retry-After": String(Math.max(1, Math.ceil(result.retryAfterMs / 1000))),
    });
  }
}

authRouter.post("/signup", async (req, res, next) => {
  try {
    const input = signupSchema.parse(req.body);
    await enforceAuthRateLimit(
      "signup",
      req,
      "Too many signup attempts. Try again later",
    );
    const result = await signup(input);
    setAuthCookies(res, result);
    res.status(201).json({ token: result.token, user: result.user });
  } catch (error) {
    next(error);
  }
});

authRouter.post("/login", async (req, res, next) => {
  try {
    const input = loginSchema.parse(req.body);
    await enforceAuthRateLimit(
      "login",
      req,
      "Too many login attempts. Try again later",
    );
    await enforceAuthRateLimit(
      `login-account:${input.email}`,
      req,
      "Too many login attempts. Try again later",
    );
    const result = await login(input);
    setAuthCookies(res, result);
    res.status(200).json({ token: result.token, user: result.user });
  } catch (error) {
    next(error);
  }
});

authRouter.post("/refresh", async (req, res, next) => {
  try {
    const refreshToken = req.cookies?.[REFRESH_TOKEN_COOKIE] as string | undefined;
    if (!refreshToken) {
      throw new AppError(401, "INVALID_REFRESH_TOKEN", "Invalid or expired refresh token");
    }
    const result = await refreshSession(refreshToken);
    setAuthCookies(res, result);
    res.status(200).json({ token: result.token, user: result.user });
  } catch (error) {
    if (error instanceof AppError && error.statusCode === 401) {
      clearAuthCookies(res);
    }
    next(error);
  }
});

authRouter.post("/logout", async (req, res, next) => {
  try {
    const refreshToken = req.cookies?.[REFRESH_TOKEN_COOKIE] as string | undefined;
    await logout(refreshToken);
    clearAuthCookies(res);
    res.status(200).json({ message: "Logged out" });
  } catch (error) {
    next(error);
  }
});

authRouter.get("/me", requireAuth, async (req, res, next) => {
  try {
    if (!req.auth) {
      throw new AppError(401, "UNAUTHORIZED", "Authentication required");
    }
    const user = await getCurrentUser(req.auth.userId);
    res.status(200).json({ user });
  } catch (error) {
    next(error);
  }
});
