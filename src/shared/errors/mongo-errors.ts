export function isDuplicateKeyError(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    (error as { code?: unknown }).code === 11000
  );
}

export function isTransactionUnsupportedError(error: unknown): boolean {
  if (typeof error !== "object" || error === null) return false;
  const candidate = error as {
    code?: unknown;
    codeName?: unknown;
    message?: unknown;
  };
  if (candidate.code === 20) return true;
  if (
    typeof candidate.codeName === "string" &&
    /IllegalOperation/i.test(candidate.codeName)
  ) {
    return true;
  }
  const message =
    typeof candidate.message === "string"
      ? candidate.message.toLowerCase()
      : "";
  return (
    message.includes("transaction numbers are only allowed on a replica set") ||
    message.includes("transactions are not supported") ||
    message.includes("does not support transactions")
  );
}
