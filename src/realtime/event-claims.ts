import { env } from "../config/env.js";

const CLAIM_TTL_MS = 60_000;
const MAX_CLAIMS = 10_000;
const claims = new Map<string, number>();

function prune(now: number): void {
  for (const [key, expiresAt] of claims) {
    if (expiresAt <= now) claims.delete(key);
  }
  while (claims.size > MAX_CLAIMS) {
    const oldest = claims.keys().next().value as string | undefined;
    if (oldest === undefined) break;
    claims.delete(oldest);
  }
}

function claim(key: string): boolean {
  if (!env.MONGO_EVENT_BRIDGE) return true;
  const now = Date.now();
  prune(now);
  if (claims.has(key)) return false;
  claims.set(key, now + CLAIM_TTL_MS);
  return true;
}

export function claimLocalEvent(key: string): boolean {
  return claim(key);
}

export function claimBridgeEvent(key: string): boolean {
  return claim(key);
}

export function clearEventClaimsForTests(): void {
  claims.clear();
}
