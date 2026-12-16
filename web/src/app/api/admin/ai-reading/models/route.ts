import { withAuthenticatedActor } from "@/server/auth/authenticated-actor";
import { errorResponse, json, optionalText, readJsonObject } from "@/server/http/json-route";
import { LedgerRequestError, requireOwnedWorkspace } from "@/server/ledger/repository";
import { listAgentModels, resolveAgentAccess } from "@/server/ocr/ai-reading";

export const runtime = "nodejs";

/** Lists the models of the agent being set up, before its settings are saved. POST because the body may hold a key. */
export async function POST(request: Request) {
  try {
    const body = await readJsonObject(request);
    const { provider } = body;
    if (provider !== "server" && provider !== "workspace") throw new LedgerRequestError("Fournisseur de l’agent IA invalide.", 422);
    const input = {
      provider,
      baseUrl: optionalText(body.baseUrl, 500, "Adresse de l’agent"),
      apiKey: optionalText(body.apiKey, 500, "Clé"),
    } as const;
    const access = await withAuthenticatedActor(request, async (client) =>
      resolveAgentAccess(client, await requireOwnedWorkspace(client, body.workspaceId), input));
    return json({ models: await listAgentModels(access) });
  } catch (error) {
    return errorResponse(error, "La liste des modèles est indisponible.");
  }
}
