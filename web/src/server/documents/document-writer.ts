import "server-only";

import type { PoolClient } from "pg";
import { withAuthenticatedActor } from "@/server/auth/authenticated-actor";
import type { AccessIdentity } from "@/server/auth/cloudflare-access";
import { logFailure } from "@/server/http/log-failure";
import { removePrivateDocument, ScannedDocument, writePrivateDocument } from "./private-store";

type WriteDocument = (objectKey: string, bytes: Uint8Array) => Promise<void>;

class ScanRequired extends Error {
  constructor(readonly bytes: Uint8Array) { super("The document must be scanned first."); }
}

/**
 * Like withAuthenticatedActor, for an operation that stores a file. A scan can take two minutes, so it
 * never runs inside a transaction: the operation first runs up to its call to `write`, which proves that
 * the person may store the file, and is rolled back. It runs again in full once the file is accepted.
 */
export async function withDocumentWriter<T>(
  request: Request,
  operation: (client: PoolClient, identity: AccessIdentity, actorId: string, write: WriteDocument) => Promise<T>,
): Promise<T> {
  let scanned: ScannedDocument | null = null;
  while (true) {
    try {
      return await withAuthenticatedActor(request, async (client, identity, actorId) => {
        const written: string[] = [];
        try {
          return await operation(client, identity, actorId, async (objectKey, bytes) => {
            if (!scanned || Buffer.compare(scanned.bytes, bytes) !== 0) throw new ScanRequired(bytes);
            await writePrivateDocument(objectKey, scanned);
            written.push(objectKey);
          });
        } catch (error) {
          // After a failed COMMIT the file stays: the database may still have recorded it.
          for (const objectKey of written) {
            await removePrivateDocument(objectKey).catch((cause: unknown) => logFailure("Unable to remove an unlinked private file.", cause));
          }
          throw error;
        }
      });
    } catch (error) {
      if (!(error instanceof ScanRequired)) throw error;
      scanned = await ScannedDocument.scan(error.bytes);
    }
  }
}
