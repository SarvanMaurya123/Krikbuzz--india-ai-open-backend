import type { NextFunction, Request, Response } from "express";
import jwt from "jsonwebtoken";
import { env } from "../config/env.js";
import { UserModel } from "../models/user.model.js";
import { ACCESS_TOKEN_COOKIE } from "../modules/auth/auth.constants.js";
import { AppError } from "../shared/errors/app-error.js";

export interface AuthPayload {
  userId: string;
  role: "fan" | "admin";
}

declare global {
  namespace Express {
    interface Request {
      auth?: AuthPayload;
    }
  }
}

function extractAccessToken(req: Request): string | undefined {
  const authHeader = req.headers.authorization;
  if (typeof authHeader === "string" && authHeader.startsWith("Bearer ")) {
    const bearer = authHeader.slice(7).trim();
    if (bearer.length > 0) return bearer;
  }
  return req.cookies?.[ACCESS_TOKEN_COOKIE] as string | undefined;
}

export function requireAuth(req: Request, _res: Response, next: NextFunction): void {
  const token = extractAccessToken(req);

  if (!token) {
    next(new AppError(401, "UNAUTHORIZED", "Authentication required"));
    return;
  }

  let userId: string;
  try {
    const payload = jwt.verify(token, env.JWT_ACCESS_SECRET, {
      algorithms: ["HS256"],
    }) as jwt.JwtPayload;
    if (typeof payload.sub !== "string" || payload.sub.length === 0) {
      throw new Error("Invalid token payload");
    }
    userId = payload.sub;
  } catch {
    next(new AppError(401, "INVALID_TOKEN", "Invalid or expired access token"));
    return;
  }

  void UserModel.findById(userId)
    .select("role status")
    .lean()
    .then((user) => {
      if (!user || user.status !== "active") {
        next(new AppError(401, "UNAUTHORIZED", "Authentication required"));
        return;
      }
      req.auth = {
        userId,
        role: user.role === "admin" ? "admin" : "fan",
      };
      next();
    })
    .catch(next);
}
