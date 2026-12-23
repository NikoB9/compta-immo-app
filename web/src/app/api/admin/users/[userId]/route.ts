import { withAuthenticatedActor } from "@/server/auth/authenticated-actor";
import { errorResponse, json, readJsonObject } from "@/server/http/json-route";
import { readHistory, requireAdministeredUser, setUserActive, setUserAdministrator } from "@/server/ledger/people";
import { signatureState } from "@/server/documents/profile-signature";
import { readProfile } from "@/server/ledger/profile";
import { isUuid, LedgerRequestError, requireOwnedWorkspace } from "@/server/ledger/repository";

export const runtime = "nodejs";
type RouteContext = { params: Promise<{ userId: string }> };

export async function GET(request: Request, { params }: RouteContext) {
  try {
    const { userId } = await params;
    if (!isUuid(userId)) throw new LedgerRequestError("Utilisateur introuvable.", 404);
    const requested = new URL(request.url).searchParams.get("workspaceId");
    return json(await withAuthenticatedActor(request, async (client) => {
      const workspaceId = await requireOwnedWorkspace(client, requested);
      return { profile: await readProfile(client, userId), signature: await signatureState(client, userId), history: await readHistory(client, workspaceId, userId) };
    }));
  } catch (error) {
    return errorResponse(error, "La fiche de cet utilisateur est indisponible.");
  }
}

/** Accepts `active` or `administrator`, one change per request. */
export async function PATCH(request: Request, { params }: RouteContext) {
  try {
    const { userId } = await params;
    const body = await readJsonObject(request);
    if (!isUuid(userId)) throw new LedgerRequestError("Utilisateur introuvable.", 404);
    const { active, administrator } = body;
    if ((typeof active === "boolean") === (typeof administrator === "boolean")) throw new LedgerRequestError("Indiquez un seul changement.", 422);
    await withAuthenticatedActor(request, async (client, _identity, actorId) => {
      const workspaceId = await requireOwnedWorkspace(client, body.workspaceId);
      await requireAdministeredUser(client, userId);
      if (typeof active === "boolean") await setUserActive(client, workspaceId, actorId, userId, active);
      else await setUserAdministrator(client, workspaceId, actorId, userId, administrator === true);
    });
    return json({ updated: true });
  } catch (error) {
    return errorResponse(error, "Ce compte n’a pas pu être modifié.");
  }
}
