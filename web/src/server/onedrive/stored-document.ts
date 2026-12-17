import "server-only";

import { readPrivateDocument } from "@/server/documents/private-store";
import { sha256Hex } from "./copy-plan";
import { OneDriveError } from "./microsoft";

export type StoredDocument = { objectKey: string; byteSize: number; sha256: string };

/** A damaged file is reported and never replaces a good copy. */
export async function readStoredDocument({ objectKey, byteSize, sha256 }: StoredDocument): Promise<Uint8Array> {
  const bytes = await readPrivateDocument(objectKey).catch(() => { throw new OneDriveError("Le fichier est introuvable sur le serveur.", "file"); });
  if (bytes.byteLength !== byteSize || sha256Hex(bytes) !== sha256.trim()) throw new OneDriveError("Le fichier est abîmé sur le serveur.", "file");
  return bytes;
}
