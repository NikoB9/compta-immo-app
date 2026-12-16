import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";

/** `SETTINGS_ENCRYPTION_KEY` is 32 random bytes in base64. Without it, keys cannot be stored from the interface. */
export function settingsKey(value = process.env.SETTINGS_ENCRYPTION_KEY): Buffer | null {
  const key = Buffer.from(value?.trim() ?? "", "base64");
  return key.byteLength === 32 ? key : null;
}

/** The workspace id is authenticated, so a stored value copied to another workspace does not decrypt. */
export function encryptSecret(secret: string, workspaceId: string, key: Buffer) {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv).setAAD(Buffer.from(workspaceId));
  const data = Buffer.concat([cipher.update(secret, "utf8"), cipher.final()]);
  return ["v1", iv, cipher.getAuthTag(), data].map((part) => typeof part === "string" ? part : part.toString("base64url")).join(".");
}

/** Returns null when the value was encrypted with another key or altered. */
export function decryptSecret(stored: string, workspaceId: string, key: Buffer): string | null {
  const [version, iv, tag, data] = stored.split(".");
  if (version !== "v1" || !iv || !tag || !data) return null;
  try {
    const decipher = createDecipheriv("aes-256-gcm", key, Buffer.from(iv, "base64url"), { authTagLength: 16 })
      .setAAD(Buffer.from(workspaceId)).setAuthTag(Buffer.from(tag, "base64url"));
    return Buffer.concat([decipher.update(Buffer.from(data, "base64url")), decipher.final()]).toString("utf8");
  } catch { return null; }
}
