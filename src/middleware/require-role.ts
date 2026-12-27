import type { NextFunction, Request, Response } from "express";
import { AppError } from "../shared/errors/app-error.js";
import type { AuthPayload } from "./require-auth.js";

export type UserRole = AuthPayload["role"];

export function requireRole(...roles: UserRole[]) {
  return (req: Request, _res: Response, next: NextFunction): void => {
    if (!req.auth) {
      next(new AppError(401, "UNAUTHORIZED", "Authentication required"));
      return;
    }
    if (!roles.includes(req.auth.role)) {
      next(new AppError(403, "FORBIDDEN", "Insufficient permissions"));
      return;
    }
    next();
  };
}
