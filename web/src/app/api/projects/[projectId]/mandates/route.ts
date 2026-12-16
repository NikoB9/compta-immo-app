import { AccessConfigurationError } from "@/server/auth/cloudflare-access";
import { RequestAuthorizationError, withAuthenticatedActor } from "@/server/auth/authenticated-actor";
import { mandateDataSha256 } from "@/server/mandate-pdf";
import { validateMandateData } from "@/server/mandate-data";
import { readUtf8Body, RequestBodyError } from "@/server/http/request-body";
import { appendAuditEvent, isUuid, LedgerRequestError, requireOwnedWorkspace } from "@/server/ledger/repository";
import { safeIntegerCents } from "../../../../../../../packages/domain/src/money.js";

export const runtime = "nodejs";
const MAX_BODY_BYTES = 32 * 1024;
type RouteContext = { params: Promise<{ projectId: string }> };

export async function GET(request: Request, { params }: RouteContext) {
  try {
    const { projectId } = await params;
    if (!isUuid(projectId)) throw new LedgerRequestError("Chantier introuvable.", 404);
    const mandates = await withAuthenticatedActor(request, async (client, identity) => {
      const includeArchived = new URL(request.url).searchParams.get("includeArchived") === "1";
      const project = await client.query<{ workspace_id: string }>("SELECT workspace_id FROM app.construction_project WHERE id = $1", [projectId]);
      if (!project.rows[0]) throw new LedgerRequestError("Chantier introuvable.", 404);
      if (includeArchived) await requireOwnedWorkspace(client, project.rows[0].workspace_id);
      const result = await client.query(
        `SELECT m.id, m.title, m.mandate_data AS "mandateData", m.content_sha256 AS "contentSha256",
                m.source_document_id AS "sourceDocumentId", d.original_filename AS "originalFilename",
                m.amount_limit_cents AS "amountLimitCents", m.amount_limit_source AS "amountLimitSource",
                m.amount_limit_review_status AS "amountLimitReviewStatus", m.amount_limit_evidence AS "amountLimitEvidence",
                m.archived_at AS "archivedAt", m.lifecycle_status AS "lifecycleStatus",
                m.created_at AS "createdAt", m.updated_at AS "updatedAt",
                COALESCE((SELECT json_agg(json_build_object(
                  'partyRole', s.party_role, 'signerEmail', s.signer_email, 'signerName', s.signer_name,
                  'consentText', s.consent_text, 'contentSha256', s.content_sha256,
                  'signatureImageDocumentId', s.signature_image_document_id, 'signedAt', s.signed_at
                ) ORDER BY s.signed_at) FROM app.project_mandate_signature s WHERE s.mandate_id = m.id), '[]'::json) AS signatures
         FROM app.project_mandate m LEFT JOIN app.stored_document d ON d.id = m.source_document_id
         WHERE m.project_id = $1 AND ($2::boolean OR m.archived_at IS NULL) ORDER BY m.created_at DESC, m.id`,
        [projectId, includeArchived],
      );
      return result.rows.map((mandate) => {
        const parties = (mandate.mandateData as { parties?: Record<string, { email?: string }> } | null)?.parties;
        const yourPartyRole = (["mandant", "mandataire"] as const).find((role) => parties?.[role]?.email?.toLowerCase() === identity.email.toLowerCase()) ?? null;
        const signatures = mandate.signatures as Array<{ partyRole: string }>;
        const status = mandate.sourceDocumentId ? "imported" : signatures.length === 2 ? "signed" : mandate.lifecycleStatus === "ready_to_sign" ? "to_sign" : "draft";
        return {
          ...mandate,
          amountLimitCents: mandate.amountLimitCents === null ? null : safeIntegerCents(mandate.amountLimitCents),
          imported: Boolean(mandate.sourceDocumentId), status, yourPartyRole,
        };
      });
    });
    return json(mandates);
  } catch (error) { return errorResponse(error); }
}

export async function POST(request: Request, { params }: RouteContext) {
  try {
    const { projectId } = await params;
    if (!isUuid(projectId)) throw new LedgerRequestError("Chantier introuvable.", 404);
    const body = await readJson(request);
    if (typeof body.title !== "string" || body.title.trim().length < 1 || body.title.trim().length > 200) {
      throw new LedgerRequestError("Le titre du mandat est invalide.", 422);
    }
    const title = body.title.trim();
    const mandateData = validateMandateData(body.mandateData);
    const contentSha256 = mandateDataSha256(mandateData);
    const mandate = await withAuthenticatedActor(request, async (client, _identity, actorId) => {
      const project = await client.query<{ workspace_id: string }>(
        "SELECT workspace_id FROM app.construction_project WHERE id = $1", [projectId],
      );
      const workspaceId = project.rows[0]?.workspace_id;
      if (!workspaceId) throw new LedgerRequestError("Chantier introuvable.", 404);
      await requireOwnedWorkspace(client, workspaceId);
      const inserted = await client.query(
        `INSERT INTO app.project_mandate (workspace_id, project_id, title, mandate_data, content_sha256, created_by)
         VALUES ($1, $2, $3, $4::jsonb, $5, $6)
         RETURNING id, title, mandate_data AS "mandateData", content_sha256 AS "contentSha256", created_at AS "createdAt"`,
        [workspaceId, projectId, title, JSON.stringify(mandateData), contentSha256, actorId],
      );
      await appendAuditEvent(client, workspaceId, actorId, "project_mandate_created", inserted.rows[0].id, { contentSha256 }, "project_mandate");
      return inserted.rows[0];
    });
    return json(mandate, 201);
  } catch (error) { return errorResponse(error); }
}

async function readJson(request: Request) {
  const text = await readUtf8Body(request, MAX_BODY_BYTES);
  try { const value: unknown = JSON.parse(text); if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error(); return value as Record<string, unknown>; }
  catch { throw new LedgerRequestError("Corps JSON invalide.", 400); }
}
function json(value: unknown, status = 200) { return Response.json(value, { status, headers: { "Cache-Control": "private, no-store" } }); }
function errorResponse(error: unknown) {
  if (error instanceof RequestBodyError || error instanceof LedgerRequestError || error instanceof RequestAuthorizationError) return json({ error: error.message }, error.status);
  if (error instanceof AccessConfigurationError) return json({ error: "Authentication is not configured." }, 503);
  console.error("Mandate request failed.");
  return json({ error: "Les mandats sont indisponibles." }, 503);
}
