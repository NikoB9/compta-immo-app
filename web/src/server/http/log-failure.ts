import "server-only";

/** Logs what failed and the kind of error. The message is left out because it can hold personal data. */
export function logFailure(action: string, error: unknown) {
  const { name, code } = (error ?? {}) as { name?: unknown; code?: unknown };
  const kind = [name, code].filter((part) => typeof part === "string" && /^[\w-]{1,60}$/.test(part));
  console.error(`${action} [${kind.join(" ") || "unknown error"}]`);
}
