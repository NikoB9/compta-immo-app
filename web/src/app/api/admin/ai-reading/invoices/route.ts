import { withAuthenticatedActor } from "@/server/auth/authenticated-actor";
import { errorResponse, json } from "@/server/http/json-route";
import { LedgerRequestError, requireOwnedWorkspace } from "@/server/ledger/repository";
import { listRereadCandidates } from "@/server/ocr/reread-candidates";

export const runtime = "nodejs";

/** The invoices a batch reading would send to the agent, counted before anything is sent. */
export async function GET(request: Request) {
  try {
    const url = new URL(request.url);
    const scope = url.searchParams.get("scope");
    if (scope !== "missing" && scope !== "all") throw new LedgerRequestError("Choix des factures invalide.", 422);
    return json(await withAuthenticatedActor(request, async (client) =>
      listRereadCandidates(client, await requireOwnedWorkspace(client, url.searchParams.get("workspaceId")), scope)));
  } catch (error) {
    return errorResponse(error, "Les factures à relire sont indisponibles.");
  }
}
