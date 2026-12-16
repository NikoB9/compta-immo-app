import { withAuthenticatedActor } from "@/server/auth/authenticated-actor";
import { errorResponse, json } from "@/server/http/json-route";
import { listPeople } from "@/server/ledger/people";
import { requireOwnedWorkspace } from "@/server/ledger/repository";

export const runtime = "nodejs";

export async function GET(request: Request) {
  try {
    const requested = new URL(request.url).searchParams.get("workspaceId");
    return json(await withAuthenticatedActor(request, async (client) => listPeople(client, await requireOwnedWorkspace(client, requested))));
  } catch (error) {
    return errorResponse(error, "La liste des utilisateurs est indisponible.");
  }
}
