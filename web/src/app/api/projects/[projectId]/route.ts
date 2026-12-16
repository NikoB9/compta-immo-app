import { withAuthenticatedActor } from "@/server/auth/authenticated-actor";
import { errorResponse, json, readJsonObject, requiredText } from "@/server/http/json-route";
import { appendAuditEvent, isUuid, LedgerRequestError } from "@/server/ledger/repository";

export const runtime = "nodejs";

/** Renames a project, or closes and reopens it. A closed project stays readable. */
export async function PATCH(request: Request, { params }: { params: Promise<{ projectId: string }> }) {
  try {
    const { projectId } = await params;
    const body = await readJsonObject(request);
    if (!isUuid(projectId)) throw new LedgerRequestError("Chantier introuvable.", 404);
    const name = requiredText(body.name, 200, "Nom du chantier");
    const status = body.status;
    if (status !== "active" && status !== "closed") throw new LedgerRequestError("Statut de chantier invalide.", 422);
    const project = await withAuthenticatedActor(request, async (client, _identity, actorId) => {
      // Row policies let only workspace owners update a project.
      const updated = await client.query<{ id: string; workspace_id: string; building_id: string; name: string; status: string }>(
        `UPDATE app.construction_project SET name = $2, status = $3 WHERE id = $1 AND status <> 'archived'
         RETURNING id, workspace_id, building_id, name, status`, [projectId, name, status],
      );
      const row = updated.rows[0];
      if (!row) throw new LedgerRequestError("Chantier introuvable.", 404);
      await appendAuditEvent(client, row.workspace_id, actorId, "project_updated", projectId, { name, status }, "construction_project");
      return { ...row, can_edit: true };
    });
    return json(project);
  } catch (error) {
    return errorResponse(error, "Le chantier n’a pas pu être modifié.");
  }
}
