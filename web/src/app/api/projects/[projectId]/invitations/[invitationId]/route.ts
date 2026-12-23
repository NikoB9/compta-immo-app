import { AccessConfigurationError } from "@/server/auth/cloudflare-access";
import { RequestAuthorizationError, withAuthenticatedActor } from "@/server/auth/authenticated-actor";
import { errorResponse, json } from "@/server/http/json-route";
import { logFailure } from "@/server/http/log-failure";
import { appendAuditEvent, isUuid, LedgerRequestError, requireOwnedWorkspace } from "@/server/ledger/repository";

export const runtime = "nodejs";
type RouteContext = { params: Promise<{ projectId: string; invitationId: string }> };

/** Creates the account of a pending invitation, alone, so that its profile can be prepared. Access still comes with the acceptance. */
export async function POST(request: Request, { params }: RouteContext) {
  try {
    const { projectId, invitationId } = await params;
    if (!isUuid(projectId) || !isUuid(invitationId)) throw new LedgerRequestError("Invitation introuvable.", 404);
    return json(await withAuthenticatedActor(request, async (client) => {
      const prepared = await client.query<{ user_id: string }>(
        "SELECT app_private.prepare_invited_account(id) AS user_id FROM app.project_invitation WHERE id = $1 AND project_id = $2",
        [invitationId, projectId],
      );
      if (!prepared.rows[0]) throw new LedgerRequestError("Invitation en attente introuvable.", 404);
      return { userId: prepared.rows[0].user_id };
    }), 201);
  } catch (error) {
    return errorResponse(error, "Le compte n’a pas pu être préparé.", {
      P0002: ["Invitation en attente introuvable : elle a expiré, ou cette personne est déjà venue et son profil lui appartient.", 404],
      "23505": ["Cette adresse a déjà un compte. S’il figure dans la liste des utilisateurs, préparez son profil depuis sa fiche.", 409],
    });
  }
}

export async function DELETE(request: Request, { params }: RouteContext) {
  try {
    const { projectId, invitationId } = await params;
    if (!isUuid(projectId) || !isUuid(invitationId)) throw new LedgerRequestError("Invitation introuvable.", 404);
    const result = await withAuthenticatedActor(request, async (client, _identity, actorId) => {
      const project = await client.query<{ workspace_id: string }>("SELECT workspace_id FROM app.construction_project WHERE id = $1", [projectId]);
      if (!project.rows[0]) throw new LedgerRequestError("Chantier introuvable.", 404);
      await requireOwnedWorkspace(client, project.rows[0].workspace_id);
      const deleted = await client.query(
        `UPDATE app.project_invitation SET revoked_at = now()
         WHERE id = $1 AND project_id = $2 AND accepted_at IS NULL AND revoked_at IS NULL
         RETURNING id`,
        [invitationId, projectId],
      );
      if (!deleted.rows[0]) throw new LedgerRequestError("Invitation en attente introuvable.", 404);
      await appendAuditEvent(client, project.rows[0].workspace_id, actorId, "project_invitation_revoked", invitationId, { projectId }, "project_invitation");
      return { revoked: true };
    });
    return Response.json(result, { headers: { "Cache-Control": "private, no-store" } });
  } catch (error) {
    if (error instanceof LedgerRequestError) return Response.json({ error: error.message }, { status: error.status });
    if (error instanceof RequestAuthorizationError) return Response.json({ error: error.message }, { status: error.status });
    if (error instanceof AccessConfigurationError) return Response.json({ error: "Authentication is not configured." }, { status: 503 });
    logFailure("Project invitation revocation failed.", error);
    return Response.json({ error: "L'invitation n'a pas pu être révoquée." }, { status: 503 });
  }
}
