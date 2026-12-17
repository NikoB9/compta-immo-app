import "server-only";

import { createHash } from "node:crypto";
import type { PoolClient } from "pg";
import { logFailure } from "@/server/http/log-failure";
import { readPrivateDocument } from "./private-store";

// Until December 2026, Next passed on only the start of a body over 10 MiB. It dropped the network chunk
// that crossed the limit and everything after it. Node reads at most 64 KiB at a time, so a cut file ends
// less than 64 KiB below the limit.
const FORMER_BODY_LIMIT = 10 * 1024 * 1024;
const LARGEST_CHUNK = 64 * 1024;

export type IncompleteDocument = { id: string; filename: string; createdAt: string };
type Candidate = IncompleteDocument & { sha256: string; byteSize: number; laterObjectKeys: string[] };

/** Files that were probably cut, except those sent again in full under the same name. */
export async function findCandidates(client: PoolClient, workspaceId: string) {
  const result = await client.query<Candidate>(
    `SELECT d.id, d.original_filename AS filename, d.created_at AS "createdAt", trim(d.sha256) AS sha256, d.byte_size::int AS "byteSize",
            ARRAY(SELECT later.object_key FROM app.stored_document later
                  WHERE later.workspace_id = d.workspace_id AND later.original_filename = d.original_filename
                    AND later.created_at > d.created_at AND later.byte_size > d.byte_size) AS "laterObjectKeys"
     FROM app.stored_document d
     WHERE d.workspace_id = $1 AND d.byte_size > $2 AND d.byte_size <= $3
     ORDER BY d.created_at DESC, d.id`,
    [workspaceId, FORMER_BODY_LIMIT - LARGEST_CHUNK, FORMER_BODY_LIMIT],
  );
  return result.rows;
}

export async function keepIncomplete(candidates: Candidate[]): Promise<IncompleteDocument[]> {
  const incomplete: IncompleteDocument[] = [];
  for (const { sha256, byteSize, laterObjectKeys, ...document } of candidates) {
    if (!await wasSentAgain(laterObjectKeys, byteSize, sha256)) incomplete.push(document);
  }
  return incomplete;
}

/** Two scans often share a name. Only a file that starts with the same bytes is the complete version. */
async function wasSentAgain(objectKeys: string[], byteSize: number, sha256: string) {
  for (const objectKey of objectKeys) {
    try {
      const bytes = await readPrivateDocument(objectKey);
      if (createHash("sha256").update(bytes.subarray(0, byteSize)).digest("hex") === sha256) return true;
    } catch (error) {
      logFailure("Unable to compare a document with its complete version.", error);
    }
  }
  return false;
}
