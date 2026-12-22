/** What tells a picked file from another without reading it. */
export const fileFingerprint = (file: File) => ({ name: file.name, size: file.size, lastModified: file.lastModified, type: file.type });

type Attempt = { fingerprint: string };
const attempts = new Map<string, Attempt>();

/**
 * Gives the same attempt as long as the same operation is tried again, even after a reload, so the server records it once.
 * Change the attempt, then call `save` to keep the change for a retry.
 */
export function rememberAttempt<T extends object>(storageKey: string, fingerprint: string, fresh: () => T) {
  let previous = attempts.get(storageKey);
  if (!previous) {
    try { previous = JSON.parse(sessionStorage.getItem(storageKey) ?? "null") ?? undefined; } catch { /* Storage can be disabled. The attempt in memory still covers immediate retries. */ }
  }
  const attempt = (previous?.fingerprint === fingerprint ? previous : { ...fresh(), fingerprint }) as T & Attempt;
  attempts.set(storageKey, attempt);
  const save = () => { try { sessionStorage.setItem(storageKey, JSON.stringify(attempt)); } catch { /* Same as above. */ } };
  save();
  return { attempt, save };
}

export function attemptKey(storageKey: string, fingerprint: string) {
  return rememberAttempt(storageKey, fingerprint, () => ({ key: crypto.randomUUID() })).attempt.key;
}

export function forgetAttempt(storageKey: string) {
  attempts.delete(storageKey);
  try { sessionStorage.removeItem(storageKey); } catch { /* Same as above. */ }
}
