import { AccessConfigurationError } from "@/server/auth/cloudflare-access";
import { RequestAuthorizationError, withAuthenticatedActor } from "@/server/auth/authenticated-actor";
import { logFailure } from "@/server/http/log-failure";
import { RequestBodyError, readUtf8Body } from "@/server/http/request-body";
import { appendAuditEvent, isUuid, LedgerRequestError, requireOwnedWorkspace } from "@/server/ledger/repository";

export const runtime = "nodejs";
const MAX_BODY_BYTES = 4 * 1024;
type RouteContext = { params: Promise<{ buildingId: string; unitId: string }> };

export async function PATCH(request: Request, { params }: RouteContext) {
  try {
    assertSameOriginJson(request);
    const { buildingId, unitId } = await params;
    if (!isUuid(buildingId) || !isUuid(unitId)) throw new LedgerRequestError("Lot introuvable.", 404);
    const body = await readJson(request);
    if (body.action !== "update" && body.action !== "archive" && body.action !== "restore") throw new LedgerRequestError("Action invalide.", 422);
    const unit = await withAuthenticatedActor(request, async (client, _identity, actorId) => {
      const building = await client.query<{ workspace_id: string; active: boolean }>(
        "SELECT workspace_id, active FROM app.building_address WHERE id = $1", [buildingId],
      );
      if (!building.rows[0]) throw new LedgerRequestError("Bien introuvable.", 404);
      const workspaceId = await requireOwnedWorkspace(client, building.rows[0].workspace_id);
      const current = await client.query<{ id: string; active: boolean }>(
        "SELECT id, active FROM app.unit WHERE workspace_id = $1 AND building_id = $2 AND id = $3 FOR UPDATE",
        [workspaceId, buildingId, unitId],
      );
      if (!current.rows[0]) throw new LedgerRequestError("Lot introuvable pour ce bien.", 404);
      let updated;
      if (body.action === "update") {
        const unitRef = requiredText(body.unitRef, 80, "Référence du lot");
        const description = optionalText(body.description, 300, "Description");
        updated = (await client.query(
          `UPDATE app.unit SET unit_ref = $4, description = $5
           WHERE workspace_id = $1 AND building_id = $2 AND id = $3
           RETURNING id, unit_ref, description, active`,
          [workspaceId, buildingId, unitId, unitRef, description],
        )).rows[0];
      } else {
        if (body.action === "restore" && !building.rows[0].active) throw new LedgerRequestError("Réactivez d’abord ce bien avant le lot.", 409);
        const active = body.action === "restore";
        updated = (await client.query(
          `UPDATE app.unit SET active = $4 WHERE workspace_id = $1 AND building_id = $2 AND id = $3
           RETURNING id, unit_ref, description, active`,
          [workspaceId, buildingId, unitId, active],
        )).rows[0];
      }
      const action = body.action === "update" ? "unit_updated" : body.action === "archive" ? "unit_archived" : "unit_restored";
      await appendAuditEvent(client, workspaceId, actorId, action, unitId, { buildingId, active: updated.active }, "unit");
      return updated;
    });
    return json(unit);
  } catch (error) { return errorResponse(error); }
}

function requiredText(value: unknown, max: number, label: string) {
  if (typeof value !== "string" || !value.trim() || value.trim().length > max || value.includes("\0")) throw new LedgerRequestError(`${label} invalide.`, 422);
  return value.trim();
}
function optionalText(value: unknown, max: number, label: string) {
  if (value == null || value === "") return null;
  return requiredText(value, max, label);
}
function assertSameOriginJson(request: Request) {
  let origin: string;
  try { if (!process.env.APP_BASE_URL) throw new Error(); origin = new URL(process.env.APP_BASE_URL).origin; }
  catch { throw new AccessConfigurationError("Application origin is not configured."); }
  if (request.headers.get("origin") !== origin) throw new RequestAuthorizationError("Origine de requête non autorisée.", 403);
  if (!/^application\/json(?:\s*;|$)/i.test(request.headers.get("content-type") ?? "")) throw new LedgerRequestError("Le contenu de la requête doit être en JSON.", 400);
}
async function readJson(request: Request) {
  const text = await readUtf8Body(request, MAX_BODY_BYTES);
  try { const parsed: unknown = JSON.parse(text); if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error(); return parsed as Record<string, unknown>; }
  catch { throw new LedgerRequestError("Corps JSON invalide.", 400); }
}
function json(value: unknown, status = 200) { return Response.json(value, { status, headers: { "Cache-Control": "private, no-store" } }); }
function errorResponse(error: unknown) {
  if (error instanceof RequestBodyError || error instanceof LedgerRequestError || error instanceof RequestAuthorizationError) return json({ error: error.message }, error.status);
  if (error instanceof AccessConfigurationError) return json({ error: "Authentication is not configured." }, 503);
  if ((error as { code?: string } | null)?.code === "23505") return json({ error: "Ce lot existe déjà pour ce bien." }, 409);
  logFailure("Property unit update failed.", error);
  return json({ error: "Le lot n’a pas pu être modifié." }, 503);
}
