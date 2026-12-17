import { withAuthenticatedActor } from "@/server/auth/authenticated-actor";
import { errorResponse, json, readJsonObject } from "@/server/http/json-route";
import { isUuid, LedgerRequestError } from "@/server/ledger/repository";

export const runtime = "nodejs";

/** Chooses the project that opens first for the signed-in person. Null removes the choice. */
export async function PUT(request: Request) {
  try {
    const { projectId } = await readJsonObject(request);
    if (projectId !== null && !isUuid(projectId)) throw new LedgerRequestError("Chantier introuvable.", 404);
    await withAuthenticatedActor(request, async (client, _identity, actorId) => {
      if (projectId === null) {
        await client.query("DELETE FROM app.user_pinned_project WHERE user_id = $1", [actorId]);
        return;
      }
      // Row policies hide the projects this person cannot open.
      const pinned = await client.query(
        `INSERT INTO app.user_pinned_project (user_id, project_id)
         SELECT $1, id FROM app.construction_project WHERE id = $2 AND status = 'active'
         ON CONFLICT (user_id) DO UPDATE SET project_id = EXCLUDED.project_id, updated_at = now()`, [actorId, projectId],
      );
      if (!pinned.rowCount) throw new LedgerRequestError("Seul un chantier en cours peut être épinglé.", 404);
    });
    return json({ projectId });
  } catch (error) { return errorResponse(error, "Le chantier n’a pas pu être épinglé."); }
}
