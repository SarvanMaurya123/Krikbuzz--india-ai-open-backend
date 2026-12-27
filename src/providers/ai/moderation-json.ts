import { ModerationUnavailableError } from "./ai-provider.js";

export function stripJsonFence(text: string): string {
  const trimmed = text.trim();
  const fenced = trimmed.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i);
  return fenced?.[1]?.trim() ?? trimmed;
}

export function parseModerationJson(text: string): {
  allowed: boolean;
  reasonCode?: string;
} {
  let parsed: unknown;
  try {
    parsed = JSON.parse(stripJsonFence(text));
  } catch {
    throw new ModerationUnavailableError("Moderation provider returned invalid JSON");
  }

  if (typeof parsed !== "object" || parsed === null) {
    throw new ModerationUnavailableError("Moderation provider returned invalid payload");
  }

  const candidate = parsed as { allowed?: unknown; reasonCode?: unknown };
  if (typeof candidate.allowed !== "boolean") {
    throw new ModerationUnavailableError("Moderation provider response is missing allowed");
  }

  let reasonCode: string | undefined;
  if (typeof candidate.reasonCode === "string" && candidate.reasonCode.trim()) {
    reasonCode = candidate.reasonCode.trim().slice(0, 64);
  }

  return { allowed: candidate.allowed, reasonCode };
}
