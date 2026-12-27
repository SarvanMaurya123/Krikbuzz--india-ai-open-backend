import { RateLimitBucketModel } from "../../models/rate-limit.model.js";

export interface RateLimitResult {
  allowed: boolean;
  limit: number;
  remaining: number;
  retryAfterMs: number;
}

function isDuplicateKeyError(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    (error as { code?: unknown }).code === 11000
  );
}

function executeUpdate(
  key: string,
  pipeline: unknown[],
  options: { upsert?: boolean; new: boolean; setDefaultsOnInsert?: boolean },
): Promise<{ timestamps?: Date[] } | null> {
  const update = RateLimitBucketModel.findOneAndUpdate(
    { key },
    pipeline as unknown as Parameters<
      typeof RateLimitBucketModel.findOneAndUpdate
    >[1],
    options,
  ) as unknown;
  if (
    typeof update === "object" &&
    update !== null &&
    "lean" in update &&
    typeof (update as { lean?: unknown }).lean === "function"
  ) {
    return (update as {
      lean: () => Promise<{ timestamps?: Date[] } | null>;
    }).lean();
  }
  return update as Promise<{ timestamps?: Date[] } | null>;
}

export async function consumeRateLimit(
  key: string,
  limit: number,
  windowMs: number,
  now: Date = new Date(),
): Promise<RateLimitResult> {
  const normalizedLimit = Math.max(1, Math.floor(limit));
  const normalizedWindowMs = Math.max(1, Math.floor(windowMs));
  const cutoff = new Date(now.getTime() - normalizedWindowMs);
  const expiresAt = new Date(now.getTime() + normalizedWindowMs * 2);

  const pipeline = [
    {
      $set: {
        _active: {
          $filter: {
            input: { $ifNull: ["$timestamps", []] },
            as: "timestamp",
            cond: { $gt: ["$$timestamp", cutoff] },
          },
        },
      },
    },
    {
      $set: {
        timestamps: { $concatArrays: ["$_active", [now]] },
        expiresAt,
      },
    },
    {
      $unset: "_active",
    },
  ];

  let bucket: { timestamps?: Date[] } | null;
  try {
    bucket = await executeUpdate(key, pipeline, {
      upsert: true,
      new: true,
      setDefaultsOnInsert: true,
    });
  } catch (error) {
    if (!isDuplicateKeyError(error)) throw error;
    bucket = await executeUpdate(key, pipeline, { new: true });
  }

  const timestamps = (bucket?.timestamps ?? [now]).map((timestamp) =>
    timestamp instanceof Date ? timestamp : new Date(timestamp),
  );
  const activeBefore = Math.max(0, timestamps.length - 1);
  const allowed = activeBefore < normalizedLimit;
  const oldest = timestamps[0] ?? now;
  const retryAfterMs = allowed
    ? 0
    : Math.max(0, oldest.getTime() + normalizedWindowMs - now.getTime());

  return {
    allowed,
    limit: normalizedLimit,
    remaining: allowed
      ? Math.max(0, normalizedLimit - activeBefore - 1)
      : 0,
    retryAfterMs,
  };
}
