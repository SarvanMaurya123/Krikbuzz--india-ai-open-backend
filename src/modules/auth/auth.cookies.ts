import type { CookieOptions, Response } from "express";
import ms from "ms";
import { env } from "../../config/env.js";
import { ACCESS_TOKEN_COOKIE, REFRESH_TOKEN_COOKIE } from "./auth.constants.js";

const isProduction = env.NODE_ENV === "production";

function baseCookieOptions(): CookieOptions {
  return {
    httpOnly: true,
    secure: isProduction,
    sameSite: "lax",
  };
}

export function accessCookieOptions(): CookieOptions {
  return {
    ...baseCookieOptions(),
    path: "/",
    maxAge: ms(env.JWT_ACCESS_TTL as ms.StringValue) ?? 10 * 60 * 1000,
  };
}

export function refreshCookieOptions(): CookieOptions {
  return {
    ...baseCookieOptions(),
    path: `${env.API_BASE_PATH}/auth`,
    maxAge: env.JWT_REFRESH_TTL_MS,
  };
}

export function setAuthCookies(
  res: Response,
  tokens: { accessToken: string; refreshToken: string },
): void {
  res.cookie(ACCESS_TOKEN_COOKIE, tokens.accessToken, accessCookieOptions());
  res.cookie(REFRESH_TOKEN_COOKIE, tokens.refreshToken, refreshCookieOptions());
}

export function clearAuthCookies(res: Response): void {
  const base = baseCookieOptions();
  res.clearCookie(ACCESS_TOKEN_COOKIE, { ...base, path: "/" });
  res.clearCookie(REFRESH_TOKEN_COOKIE, {
    ...base,
    path: `${env.API_BASE_PATH}/auth`,
  });
}
