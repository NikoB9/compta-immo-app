import { AccessConfigurationError } from "@/server/auth/cloudflare-access";
import { RequestAuthorizationError, withAuthenticatedActor } from "@/server/auth/authenticated-actor";
import { logFailure } from "@/server/http/log-failure";
import { RequestBodyError, readUtf8Body } from "@/server/http/request-body";
import { appendAuditEvent, isUuid, LedgerRequestError, requireOwnedWorkspace } from "@/server/ledger/repository";

export const runtime = "nodejs";
const MAX_BODY_BYTES = 8 * 1024;
type RouteContext = { params: Promise<{ buildingId: string }> };

export async function PATCH(request: Request, { params }: RouteContext) {
  try {
    assertSameOriginJson(request);
    const { buildingId } = await params;
    if (!isUuid(buildingId)) throw new LedgerRequestError("Bien introuvable.", 404);
    const body = await readJson(request);
    const action = body.action;
    if (action !== "update" && action !== "archive" && action !== "restore") throw new LedgerRequestError("Action invalide.", 422);
    const updated = await withAuthenticatedActor(request, async (client, _identity, actorId) => {
      const current = await client.query<{ workspace_id: string; active: boolean }>(
        "SELECT workspace_id, active FROM app.building_address WHERE id = $1 FOR UPDATE", [buildingId],
      );
      if (!current.rows[0]) throw new LedgerRequestError("Bien introuvable.", 404);
      const workspaceId = await requireOwnedWorkspace(client, current.rows[0].workspace_id);
      if (action === "archive") {
        const activeProjects = await client.query(
          "SELECT 1 FROM app.construction_project WHERE workspace_id = $1 AND building_id = $2 AND status = 'active' LIMIT 1",
          [workspaceId, buildingId],
        );
        if (activeProjects.rows.length) throw new LedgerRequestError("Fermez ou archivez les chantiers actifs de ce bien avant de l’archiver.", 409);
      }
      let row;
      if (action === "update") {
        const label = requiredText(body.label, 160, "Nom du bien");
        const addressLine1 = requiredText(body.addressLine1, 240, "Adresse");
        const addressLine2 = optionalText(body.addressLine2, 240, "Complément d’adresse");
        const postalCode = requiredText(body.postalCode, 24, "Code postal");
        const locality = requiredText(body.locality, 120, "Commune");
        row = (await client.query(
          `UPDATE app.building_address SET label = $3, address_line1 = $4, address_line2 = $5,
             postal_code = $6, locality = $7
           WHERE workspace_id = $1 AND id = $2
           RETURNING id, workspace_id, label, address_line1, address_line2, postal_code, locality, active`,
          [workspaceId, buildingId, label, addressLine1, addressLine2, postalCode, locality],
        )).rows[0];
      } else {
        const active = action === "restore";
        row = (await client.query(
          `UPDATE app.building_address SET active = $3 WHERE workspace_id = $1 AND id = $2
           RETURNING id, workspace_id, label, address_line1, address_line2, postal_code, locality, active`,
          [workspaceId, buildingId, active],
        )).rows[0];
      }
      await appendAuditEvent(client, workspaceId, actorId, `building_${action === "update" ? "updated" : action === "archive" ? "archived" : "restored"}`,
        buildingId, { active: row.active }, "building_address");
      return row;
    });
    return json(updated);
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
  logFailure("Building update failed.", error);
  return json({ error: "Le bien n’a pas pu être modifié." }, 503);
}
