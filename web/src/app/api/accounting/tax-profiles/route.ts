import { logFailure } from "@/server/http/log-failure";
import { AccessConfigurationError } from "@/server/auth/cloudflare-access";
import { RequestAuthorizationError, withAuthenticatedActor } from "@/server/auth/authenticated-actor";
import { appendAuditEvent, isUuid, LedgerRequestError, requireOwnedWorkspace } from "@/server/ledger/repository";
import { readUtf8Body, RequestBodyError } from "@/server/http/request-body";
import type { PoolClient } from "pg";

export const runtime = "nodejs";
const MAX_BODY_BYTES = 8 * 1024;
type ProfileStatus = "draft" | "needs_review" | "confirmed";

export async function GET(request: Request) {
  try {
    const params = new URL(request.url).searchParams;
    const workspaceId = params.get("workspaceId");
    const buildingId = params.get("buildingId");
    const unitId = params.get("unitId") || null;
    const year = readYear(params.get("year"));
    if (!isUuid(workspaceId) || !isUuid(buildingId) || (unitId && !isUuid(unitId))) throw new LedgerRequestError("Bien ou espace invalide.", 422);
    const profile = await withAuthenticatedActor(request, async (client) => {
      const ownerWorkspaceId = await requireOwnedWorkspace(client, workspaceId);
      await requireTargetUnit(client, ownerWorkspaceId, buildingId, unitId);
      const result = await client.query(
        `SELECT id, rental_type AS "rentalType", tax_regime AS "taxRegime", status,
                effective_year AS "effectiveYear", confirmed_at AS "confirmedAt"
         FROM app.tax_profile
         WHERE workspace_id = $1 AND building_id = $2
           AND unit_id IS NOT DISTINCT FROM $3::uuid AND effective_year = $4`,
        [ownerWorkspaceId, buildingId, unitId, year],
      );
      return result.rows[0] ?? null;
    });
    return json(profile);
  } catch (error) { return errorResponse(error); }
}

export async function PUT(request: Request) {
  try {
    const body = await readJson(request);
    const workspaceId = body.workspaceId;
    const buildingId = body.buildingId;
    const unitId = body.unitId === null || body.unitId === "" ? null : body.unitId;
    const year = readYear(body.year);
    if (!isUuid(workspaceId) || !isUuid(buildingId) || (unitId !== null && !isUuid(unitId))) throw new LedgerRequestError("Bien ou espace invalide.", 422);
    if (body.rentalType !== "unfurnished" && body.rentalType !== "furnished" && body.rentalType !== "other") throw new LedgerRequestError("Type de location invalide.", 422);
    if (typeof body.taxRegime !== "string" || !body.taxRegime.trim() || body.taxRegime.trim().length > 120 || body.taxRegime.includes("\0")) {
      throw new LedgerRequestError("Indiquez le régime fiscal applicable, sans qualification automatique.", 422);
    }
    if (body.status !== "needs_review" && body.status !== "confirmed") throw new LedgerRequestError("Choisissez une revue à faire ou une confirmation explicite.", 422);
    const taxRegime = body.taxRegime.trim();
    const rentalType = body.rentalType;
    const status = body.status as ProfileStatus;
    const saved = await withAuthenticatedActor(request, async (client, _identity, actorId) => {
      const ownerWorkspaceId = await requireOwnedWorkspace(client, workspaceId);
      await requireTargetUnit(client, ownerWorkspaceId, buildingId, unitId);
      await client.query("SELECT pg_advisory_xact_lock(hashtext($1), hashtext($2))", [
        ownerWorkspaceId, `${buildingId}:${unitId ?? "building"}:${year}`,
      ]);
      const existing = await client.query<{ id: string }>(
        `SELECT id FROM app.tax_profile
         WHERE workspace_id = $1 AND building_id = $2
           AND unit_id IS NOT DISTINCT FROM $3::uuid AND effective_year = $4 FOR UPDATE`,
        [ownerWorkspaceId, buildingId, unitId, year],
      );
      const confirmedBy = status === "confirmed" ? actorId : null;
      const result = existing.rows[0]
        ? await client.query(
          `UPDATE app.tax_profile SET rental_type = $3, tax_regime = $4, status = $5,
             confirmed_by = $6, confirmed_at = CASE WHEN $5 = 'confirmed' THEN now() ELSE NULL END
           WHERE workspace_id = $1 AND id = $2
           RETURNING id, rental_type AS "rentalType", tax_regime AS "taxRegime", status,
                     effective_year AS "effectiveYear", confirmed_at AS "confirmedAt"`,
          [ownerWorkspaceId, existing.rows[0].id, rentalType, taxRegime, status, confirmedBy],
        )
        : await client.query(
          `INSERT INTO app.tax_profile
             (workspace_id, building_id, unit_id, effective_year, rental_type, tax_regime, status, confirmed_by, confirmed_at)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, CASE WHEN $7 = 'confirmed' THEN now() ELSE NULL END)
           RETURNING id, rental_type AS "rentalType", tax_regime AS "taxRegime", status,
                     effective_year AS "effectiveYear", confirmed_at AS "confirmedAt"`,
          [ownerWorkspaceId, buildingId, unitId, year, rentalType, taxRegime, status, confirmedBy],
        );
      await appendAuditEvent(client, ownerWorkspaceId, actorId,
        status === "confirmed" ? "tax_profile_confirmed" : "tax_profile_saved", result.rows[0].id,
        { year, rentalType, taxRegime, status, unitId });
      return result.rows[0];
    });
    return json(saved);
  } catch (error) { return errorResponse(error); }
}

async function requireTargetUnit(client: PoolClient, workspaceId: string, buildingId: string, unitId: string | null) {
  const building = await client.query("SELECT id FROM app.building_address WHERE workspace_id = $1 AND id = $2", [workspaceId, buildingId]);
  if (!building.rowCount) throw new LedgerRequestError("Adresse introuvable dans cet espace.", 404);
  if (unitId) {
    const unit = await client.query("SELECT id FROM app.unit WHERE workspace_id = $1 AND building_id = $2 AND id = $3", [workspaceId, buildingId, unitId]);
    if (!unit.rowCount) throw new LedgerRequestError("Lot introuvable dans cette adresse.", 404);
  }
}

function readYear(value: unknown) {
  const year = typeof value === "number" ? value : typeof value === "string" && /^\d{4}$/.test(value) ? Number(value) : NaN;
  if (!Number.isInteger(year) || year < 1900 || year > 2200) throw new LedgerRequestError("Année fiscale invalide.", 422);
  return year;
}

async function readJson(request: Request) {
  const text = await readUtf8Body(request, MAX_BODY_BYTES);
  try {
    const value: unknown = JSON.parse(text);
    if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error();
    return value as Record<string, unknown>;
  } catch { throw new LedgerRequestError("Corps JSON invalide.", 400); }
}

function json(value: unknown, status = 200) { return Response.json(value, { status, headers: { "Cache-Control": "private, no-store" } }); }
function errorResponse(error: unknown) {
  if (error instanceof RequestBodyError || error instanceof LedgerRequestError || error instanceof RequestAuthorizationError) return json({ error: error.message }, error.status);
  if (error instanceof AccessConfigurationError) return json({ error: "Authentication is not configured." }, 503);
  logFailure("Tax profile request failed.", error);
  return json({ error: "Le profil fiscal est indisponible." }, 503);
}
