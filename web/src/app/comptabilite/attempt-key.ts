const attempts = new Map<string, { fingerprint: string; key: string }>();

/** Gives the same key as long as the same operation is tried again, even after a reload, so the server records it once. */
export function attemptKey(storageKey: string, fingerprint: string) {
  let previous = attempts.get(storageKey);
  if (!previous) {
    try { previous = JSON.parse(sessionStorage.getItem(storageKey) ?? "null") ?? undefined; } catch { /* Storage can be disabled. The key in memory still covers immediate retries. */ }
  }
  const attempt = previous?.fingerprint === fingerprint ? previous : { fingerprint, key: crypto.randomUUID() };
  attempts.set(storageKey, attempt);
  try { sessionStorage.setItem(storageKey, JSON.stringify(attempt)); } catch { /* Same as above. */ }
  return attempt.key;
}

export function forgetAttempt(storageKey: string) {
  attempts.delete(storageKey);
  try { sessionStorage.removeItem(storageKey); } catch { /* Same as above. */ }
}
