import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../models/rate-limit.model.js", () => ({
  RateLimitBucketModel: {
    findOneAndUpdate: vi.fn(),
  },
}));

import { RateLimitBucketModel } from "../models/rate-limit.model.js";
import { consumeRateLimit } from "../modules/chat/rate-limit.service.js";

const rateLimitModel = RateLimitBucketModel as unknown as {
  findOneAndUpdate: ReturnType<typeof vi.fn>;
};

function mockQueryResult(value: unknown) {
  const lean = vi.fn().mockResolvedValue(value);
  return { lean };
}

const NOW = new Date("2026-01-01T12:00:00.000Z");

beforeEach(() => {
  vi.clearAllMocks();
});

describe("consumeRateLimit", () => {
  it("atomically filters the rolling window, appends the attempt and sets a TTL", async () => {
    rateLimitModel.findOneAndUpdate.mockReturnValue(
      mockQueryResult({ timestamps: [NOW] }),
    );

    const result = await consumeRateLimit("krikbuzz:rate:chat:u1", 5, 10_000, NOW);

    expect(result).toEqual({
      allowed: true,
      limit: 5,
      remaining: 4,
      retryAfterMs: 0,
    });

    const [filter, pipeline, options] =
      rateLimitModel.findOneAndUpdate.mock.calls[0]!;
    expect(filter).toEqual({ key: "krikbuzz:rate:chat:u1" });
    expect(options).toMatchObject({ upsert: true, new: true });

    const cutoff = new Date(NOW.getTime() - 10_000);
    expect(pipeline[0].$set._active.$filter.cond).toEqual({
      $gt: ["$$timestamp", cutoff],
    });
    expect(pipeline[1].$set.timestamps).toEqual({
      $concatArrays: ["$_active", [NOW]],
    });
    expect(pipeline[1].$set.expiresAt).toEqual(
      new Date(NOW.getTime() + 20_000),
    );
    expect(pipeline[2]).toEqual({ $unset: "_active" });
  });

  it("allows the fifth attempt and rejects attempts beyond the limit", async () => {
    for (let attempt = 1; attempt <= 5; attempt += 1) {
      const timestamps = Array.from(
        { length: attempt },
        (_, index) => new Date(NOW.getTime() - index * 1000),
      );
      rateLimitModel.findOneAndUpdate.mockReturnValueOnce(
        mockQueryResult({ timestamps }),
      );
      const result = await consumeRateLimit("key", 5, 10_000, NOW);
      expect(result.allowed).toBe(true);
      expect(result.remaining).toBe(5 - attempt);
    }

    const oldest = new Date(NOW.getTime() - 6_000);
    const blockedTimestamps = [
      oldest,
      ...Array.from(
        { length: 4 },
        (_, index) => new Date(NOW.getTime() - index * 1000),
      ),
      NOW,
    ];
    rateLimitModel.findOneAndUpdate.mockReturnValueOnce(
      mockQueryResult({ timestamps: blockedTimestamps }),
    );

    const blocked = await consumeRateLimit("key", 5, 10_000, NOW);
    expect(blocked).toEqual({
      allowed: false,
      limit: 5,
      remaining: 0,
      retryAfterMs: 4_000,
    });
  });

  it("retries without upsert after a concurrent duplicate-key insert", async () => {
    rateLimitModel.findOneAndUpdate
      .mockRejectedValueOnce(Object.assign(new Error("duplicate"), { code: 11000 }))
      .mockReturnValueOnce(mockQueryResult({ timestamps: [NOW, NOW] }));

    const result = await consumeRateLimit("key", 1, 10_000, NOW);

    expect(result.allowed).toBe(false);
    expect(rateLimitModel.findOneAndUpdate).toHaveBeenCalledTimes(2);
    expect(rateLimitModel.findOneAndUpdate.mock.calls[1]![2]).toEqual({
      new: true,
    });
  });
});
