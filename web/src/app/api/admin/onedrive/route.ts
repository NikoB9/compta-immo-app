import { json, readJsonObject } from "@/server/http/json-route";
import { LedgerRequestError } from "@/server/ledger/repository";
import { describeConnection, disconnect, saveMode } from "@/server/onedrive/connection";
import { asStorageOwner, storageErrorResponse } from "@/server/onedrive/owner-request";

export const runtime = "nodejs";

export async function GET(request: Request) {
  try {
    return json(await asStorageOwner(request, new URL(request.url).searchParams.get("workspaceId"), describeConnection));
  } catch (error) {
    return storageErrorResponse(error, "L’état de la copie vers OneDrive est indisponible.");
  }
}

export async function PUT(request: Request) {
  try {
    const { workspaceId: requested, mode } = await readJsonObject(request);
    if (mode !== "manual" && mode !== "daily") throw new LedgerRequestError("Fréquence de copie invalide.", 422);
    return json(await asStorageOwner(request, requested, async (client, workspaceId, actorId) => {
      await saveMode(client, workspaceId, actorId, mode);
      return describeConnection(client, workspaceId);
    }));
  } catch (error) {
    return storageErrorResponse(error, "La fréquence de copie n’a pas pu être enregistrée.");
  }
}

export async function DELETE(request: Request) {
  try {
    const { workspaceId: requested } = await readJsonObject(request);
    return json(await asStorageOwner(request, requested, async (client, workspaceId, actorId) => {
      await disconnect(client, workspaceId, actorId);
      return describeConnection(client, workspaceId);
    }));
  } catch (error) {
    return storageErrorResponse(error, "OneDrive n’a pas pu être déconnecté.");
  }
}
