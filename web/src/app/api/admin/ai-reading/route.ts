import { withAuthenticatedActor } from "@/server/auth/authenticated-actor";
import { errorResponse, json, optionalText, readJsonObject } from "@/server/http/json-route";
import { LedgerRequestError, requireOwnedWorkspace } from "@/server/ledger/repository";
import { describeAiReading, saveAiReading } from "@/server/ocr/ai-reading";

export const runtime = "nodejs";

export async function GET(request: Request) {
  try {
    const requested = new URL(request.url).searchParams.get("workspaceId");
    return json(await withAuthenticatedActor(request, async (client) => describeAiReading(client, await requireOwnedWorkspace(client, requested))));
  } catch (error) {
    return errorResponse(error, "Les réglages de l’agent IA sont indisponibles.");
  }
}

export async function PUT(request: Request) {
  try {
    const body = await readJsonObject(request);
    const { enabled, mode, provider } = body;
    if (typeof enabled !== "boolean" || (mode !== "manual" && mode !== "automatic") || (provider !== "server" && provider !== "workspace")) {
      throw new LedgerRequestError("Réglages de l’agent IA invalides.", 422);
    }
    const input = {
      enabled, mode, provider,
      baseUrl: optionalText(body.baseUrl, 500, "Adresse de l’agent"),
      apiKey: optionalText(body.apiKey, 500, "Clé"),
      model: optionalText(body.model, 200, "Modèle"),
      instructions: optionalText(body.instructions, 2000, "Consignes"),
    } as const;
    return json(await withAuthenticatedActor(request, async (client, _identity, actorId) => {
      const workspaceId = await requireOwnedWorkspace(client, body.workspaceId);
      await saveAiReading(client, workspaceId, actorId, input);
      return describeAiReading(client, workspaceId);
    }));
  } catch (error) {
    return errorResponse(error, "Les réglages de l’agent IA n’ont pas pu être enregistrés.");
  }
}
