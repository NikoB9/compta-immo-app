import { withAuthenticatedActor } from "@/server/auth/authenticated-actor";
import { errorResponse, json, readJsonObject } from "@/server/http/json-route";
import { grantProjectAccess } from "@/server/ledger/people";
import { isUuid, LedgerRequestError, requireOwnedWorkspace } from "@/server/ledger/repository";

export const runtime = "nodejs";

/** Gives a person who already has an account access to one more project, without an invitation. */
export async function POST(request: Request, { params }: { params: Promise<{ userId: string }> }) {
  try {
    const { userId } = await params;
    const body = await readJsonObject(request);
    const projectId = body.projectId;
    if (!isUuid(userId) || !isUuid(projectId)) throw new LedgerRequestError("Utilisateur ou chantier introuvable.", 404);
    await withAuthenticatedActor(request, async (client, _identity, actorId) => {
      const workspaceId = await requireOwnedWorkspace(client, body.workspaceId);
      await grantProjectAccess(client, workspaceId, actorId, userId, projectId);
    });
    return json({ granted: true }, 201);
  } catch (error) {
    return errorResponse(error, "L’accès n’a pas pu être donné.");
  }
}
