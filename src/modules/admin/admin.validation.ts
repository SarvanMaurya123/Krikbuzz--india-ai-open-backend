import { z } from "zod";

export const adminUserIdSchema = z
  .string()
  .trim()
  .regex(/^[0-9a-fA-F]{24}$/, "Invalid user id");

export const adminRoleSchema = z.enum(["fan", "admin"]);
export const adminUserStatusSchema = z.enum(["active", "disabled"]);

export const listUsersQuerySchema = z
  .object({
    page: z.coerce.number().int().min(1).max(100_000).default(1),
    limit: z.coerce.number().int().min(1).max(100).default(20),
    search: z
      .string()
      .trim()
      .max(100)
      .optional()
      .transform((value) => (value ? value : undefined)),
    role: adminRoleSchema.optional(),
    status: adminUserStatusSchema.optional(),
  })
  .strict();

export const updateUserRoleSchema = z
  .object({
    role: adminRoleSchema,
  })
  .strict();

export const updateUserStatusSchema = z
  .object({
    status: adminUserStatusSchema,
  })
  .strict();

export const auditLogQuerySchema = z
  .object({
    limit: z.coerce.number().int().min(1).max(100).default(50),
  })
  .strict();
