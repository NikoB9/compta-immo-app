import { withAuthenticatedActor } from "@/server/auth/authenticated-actor";
import { errorResponse, json, readJsonObject } from "@/server/http/json-route";
import { requireAdministeredUser } from "@/server/ledger/people";
import { saveProfile, validateProfile } from "@/server/ledger/profile";
import { appendAuditEvent, isUuid, LedgerRequestError, requireOwnedWorkspace } from "@/server/ledger/repository";

export const runtime = "nodejs";

export async function PUT(request: Request, { params }: { params: Promise<{ userId: string }> }) {
  try {
    const { userId } = await params;
    const body = await readJsonObject(request);
    if (!isUuid(userId)) throw new LedgerRequestError("Utilisateur introuvable.", 404);
    const profile = validateProfile(body);
    return json(await withAuthenticatedActor(request, async (client, _identity, actorId) => {
      const workspaceId = await requireOwnedWorkspace(client, body.workspaceId);
      await requireAdministeredUser(client, userId);
      const saved = await saveProfile(client, userId, profile);
      await appendAuditEvent(client, workspaceId, actorId, "user_profile_updated", userId, { userId }, "user_account");
      return saved;
    }));
  } catch (error) {
    return errorResponse(error, "Le profil n’a pas pu être enregistré.");
  }
}
