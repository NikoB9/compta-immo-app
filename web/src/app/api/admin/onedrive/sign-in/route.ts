import { json, readJsonObject } from "@/server/http/json-route";
import { isUuid, LedgerRequestError } from "@/server/ledger/repository";
import { beginSignIn, checkSignIn, describeConnection } from "@/server/onedrive/connection";
import { asStorageOwner, storageErrorResponse } from "@/server/onedrive/owner-request";

export const runtime = "nodejs";

const identify = (request: Request, requested: unknown) =>
  asStorageOwner(request, requested, async (_client, workspaceId, actorId) => ({ workspaceId, actorId }));

/** Asks Microsoft for the code that the owner will type on its site. */
export async function POST(request: Request) {
  try {
    const { workspaceId: requested, clientId, authority } = await readJsonObject(request);
    if (!isUuid(clientId)) throw new LedgerRequestError("L’identifiant d’application ressemble à 1a2b3c4d-1234-4abc-8def-1234567890ab. Copiez-le depuis la page de l’application chez Microsoft.", 422);
    if (authority !== "consumers" && authority !== "organizations") throw new LedgerRequestError("Type de compte Microsoft invalide.", 422);
    const { workspaceId, actorId } = await identify(request, requested);
    await beginSignIn(actorId, workspaceId, { clientId, authority });
    return json(await asStorageOwner(request, workspaceId, describeConnection));
  } catch (error) {
    return storageErrorResponse(error, "La connexion à OneDrive n’a pas pu commencer.");
  }
}

/** Checks once whether the owner has finished at Microsoft. The page repeats it while the code is shown. */
export async function PUT(request: Request) {
  try {
    const { workspaceId: requested } = await readJsonObject(request);
    const { workspaceId, actorId } = await identify(request, requested);
    await checkSignIn(actorId, workspaceId);
    return json(await asStorageOwner(request, workspaceId, describeConnection));
  } catch (error) {
    return storageErrorResponse(error, "La connexion à OneDrive n’a pas pu être vérifiée.");
  }
}
