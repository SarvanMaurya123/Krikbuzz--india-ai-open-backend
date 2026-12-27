import path from "node:path";
import { fileURLToPath } from "node:url";
import dotenv from "dotenv";
import { z } from "zod";

const backendRoot = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../..",
);

dotenv.config({ path: path.join(backendRoot, ".env") });

// Define the schema for environment variables using Zod
const envSchema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  PORT: z.coerce.number().int().min(1).max(65535).default(4000),
  TRUST_PROXY: z
    .enum(["true", "false"])
    .default("false")
    .transform((value) => value === "true"),
  API_BASE_PATH: z.string().startsWith("/").default("/api"),
  FRONTEND_ORIGIN: z.string().min(1).default("http://localhost:3000"),

  MONGODB_URI: z.string().min(1, "MONGODB_URI is required"),

  JWT_ACCESS_SECRET: z.string().min(16, "Must be at least 16 characters"),
  JWT_ACCESS_TTL: z.string().min(1).default("10m"),
  JWT_REFRESH_TTL_MS: z.coerce
    .number()
    .int()
    .min(60_000)
    .default(7 * 24 * 60 * 60 * 1000),
  PASSWORD_HASH_COST: z.coerce.number().int().min(10).max(15).default(12),

  AI_PROVIDER: z.enum(["gemini", "mistral", "openrouter"]).default("gemini"),
  GEMINI_API_KEY: z.string().default(""),
  GEMINI_MODEL: z.string().default(""),
  MISTRAL_API_KEY: z.string().default(""),
  MISTRAL_MODEL: z.string().default(""),
  OPENROUTER_API_KEY: z.string().default(""),
  OPENROUTER_MODEL: z.string().default(""),
  MODERATION_TIMEOUT_MS: z.coerce.number().int().min(100).max(30_000).default(3000),
  MODERATION_MAX_ATTEMPTS: z.coerce.number().int().min(1).max(3).default(2),

  AI_COMMENTARY_TIMEOUT_MS: z.coerce
    .number()
    .int()
    .min(100)
    .max(30_000)
    .default(3000),
  AI_COMMENTARY_MAX_ATTEMPTS: z.coerce.number().int().min(1).max(5).default(3),
  AI_COMMENTARY_RETRY_BASE_MS: z.coerce
    .number()
    .int()
    .min(100)
    .max(60_000)
    .default(1000),
  AI_COMMENTARY_RETRY_MAX_MS: z.coerce
    .number()
    .int()
    .min(100)
    .max(300_000)
    .default(30_000),
  AI_COMMENTARY_POLL_MS: z.coerce.number().int().min(250).max(60_000).default(1000),
  AI_COMMENTARY_LEASE_MS: z.coerce
    .number()
    .int()
    .min(1000)
    .max(300_000)
    .default(30_000),
  AI_ASK_TIMEOUT_MS: z.coerce.number().int().min(100).max(30_000).default(3000),
  ASK_RATE_LIMIT_COUNT: z.coerce.number().int().min(1).default(20),
  ASK_RATE_LIMIT_WINDOW_MS: z.coerce
    .number()
    .int()
    .min(1000)
    .default(60_000),

  SIMULATOR_ENABLED: z
    .enum(["true", "false"])
    .default("true")
    .transform((value) => value === "true"),
  SIMULATOR_INTERVAL_MS: z.coerce.number().int().min(250).max(3000).default(3000),
  SIMULATOR_LEASE_TTL_MS: z.coerce.number().int().min(1000).default(10000),
  RUN_SIMULATOR_WORKER: z
    .enum(["true", "false"])
    .default("true")
    .transform((value) => value === "true"),
  RUN_COMMENTARY_WORKER: z
    .enum(["true", "false"])
    .default("true")
    .transform((value) => value === "true"),
  MONGO_EVENT_BRIDGE: z
    .enum(["true", "false"])
    .default("false")
    .transform((value) => value === "true"),

  AUTH_RATE_LIMIT_COUNT: z.coerce.number().int().min(1).default(30),
  AUTH_RATE_LIMIT_WINDOW_MS: z.coerce.number().int().min(1000).default(900_000),
  CHAT_RATE_LIMIT_COUNT: z.coerce.number().int().min(1).default(5),
  CHAT_RATE_LIMIT_WINDOW_MS: z.coerce.number().int().min(1000).default(10000),

  LOG_LEVEL: z
    .enum(["fatal", "error", "warn", "info", "debug", "trace", "silent"])
    .default("info"),
});

const result = envSchema.safeParse(process.env);

if (!result.success) {
  const details = result.error.issues
    .map((issue) => `${issue.path.join(".")}: ${issue.message}`)
    .join("\n");
  throw new Error(`Invalid environment configuration:\n${details}`);
}

export const env = result.data;
export type Env = typeof env;

export const allowedOrigins = env.FRONTEND_ORIGIN.split(",")
  .map((origin) => origin.trim())
  .filter(Boolean);
