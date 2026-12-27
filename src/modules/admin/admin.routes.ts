import { Router, type Request } from "express";
import { requireAuth } from "../../middleware/require-auth.js";
import { requireRole } from "../../middleware/require-role.js";
import { AppError } from "../../shared/errors/app-error.js";
import {
  getAdminOverview,
  listAuditLogs,
  listUsers,
  revokeUserSessions,
  updateUserRole,
  updateUserStatus,
  type AdminActor,
} from "./admin.service.js";
import {
  adminUserIdSchema,
  auditLogQuerySchema,
  listUsersQuerySchema,
  updateUserRoleSchema,
  updateUserStatusSchema,
} from "./admin.validation.js";

export const adminRouter = Router();

function actorFromRequest(req: Request): AdminActor {
  if (!req.auth) {
    throw new AppError(401, "UNAUTHORIZED", "Authentication required");
  }
  const requestId = (req as Request & { id?: unknown }).id;
  return {
    actorType: "user",
    actorId: req.auth.userId,
    requestId: typeof requestId === "string" ? requestId : undefined,
    ip: req.ip,
  };
}

adminRouter.use(requireAuth, requireRole("admin"));

adminRouter.get("/overview", async (_req, res, next) => {
  try {
    const overview = await getAdminOverview();
    res.status(200).json({ overview });
  } catch (error) {
    next(error);
  }
});

adminRouter.get("/users", async (req, res, next) => {
  try {
    const query = listUsersQuerySchema.parse(req.query);
    const result = await listUsers(query);
    res.status(200).json(result);
  } catch (error) {
    next(error);
  }
});

adminRouter.patch("/users/:id/role", async (req, res, next) => {
  try {
    const userId = adminUserIdSchema.parse(req.params.id);
    const input = updateUserRoleSchema.parse(req.body);
    const user = await updateUserRole(userId, input.role, actorFromRequest(req));
    res.status(200).json({ user });
  } catch (error) {
    next(error);
  }
});

adminRouter.patch("/users/:id/status", async (req, res, next) => {
  try {
    const userId = adminUserIdSchema.parse(req.params.id);
    const input = updateUserStatusSchema.parse(req.body);
    const user = await updateUserStatus(
      userId,
      input.status,
      actorFromRequest(req),
    );
    res.status(200).json({ user });
  } catch (error) {
    next(error);
  }
});

adminRouter.post("/users/:id/sessions/revoke", async (req, res, next) => {
  try {
    const userId = adminUserIdSchema.parse(req.params.id);
    const result = await revokeUserSessions(userId, actorFromRequest(req));
    res.status(200).json(result);
  } catch (error) {
    next(error);
  }
});

adminRouter.get("/audit-logs", async (req, res, next) => {
  try {
    const query = auditLogQuerySchema.parse(req.query);
    const logs = await listAuditLogs(query.limit);
    res.status(200).json({ logs });
  } catch (error) {
    next(error);
  }
});
