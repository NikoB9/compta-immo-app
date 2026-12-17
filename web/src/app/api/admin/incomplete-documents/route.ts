import { withAuthenticatedActor } from "@/server/auth/authenticated-actor";
import { findCandidates, keepIncomplete } from "@/server/documents/incomplete-documents";
import { errorResponse, json } from "@/server/http/json-route";
import { requireOwnedWorkspace } from "@/server/ledger/repository";

export const runtime = "nodejs";

export async function GET(request: Request) {
  try {
    const requested = new URL(request.url).searchParams.get("workspaceId");
    const candidates = await withAuthenticatedActor(request, async (client) => findCandidates(client, await requireOwnedWorkspace(client, requested)));
    return json(await keepIncomplete(candidates));
  } catch (error) {
    return errorResponse(error, "La recherche des pièces incomplètes est indisponible.");
  }
}
