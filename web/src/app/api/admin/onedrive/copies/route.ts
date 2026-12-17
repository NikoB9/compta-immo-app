import { after } from "next/server";
import { json, readJsonObject } from "@/server/http/json-route";
import { LedgerRequestError } from "@/server/ledger/repository";
import { checkCopiedFiles, claimRun, describeConnection } from "@/server/onedrive/connection";
import { runCopy } from "@/server/onedrive/copy-run";
import { asStorageOwner, storageErrorResponse } from "@/server/onedrive/owner-request";

export const runtime = "nodejs";

/** Starts a copy and answers at once. The copy goes on in the server when the page is closed. */
export async function POST(request: Request) {
  try {
    const { workspaceId: requested, checkMissing } = await readJsonObject(request);
    const { run, description } = await asStorageOwner(request, requested, async (client, workspaceId, actorId) => {
      const run = await claimRun(client, workspaceId, actorId);
      if (!run) {
        const { connected } = await describeConnection(client, workspaceId);
        throw new LedgerRequestError(connected ? "Une copie est déjà en cours." : "Connectez d’abord OneDrive.", 409);
      }
      if (checkMissing === true) await checkCopiedFiles(client, workspaceId);
      return { run, description: await describeConnection(client, workspaceId) };
    });
    after(() => runCopy(run));
    return json(description, 202);
  } catch (error) {
    return storageErrorResponse(error, "La copie n’a pas pu commencer.");
  }
}
