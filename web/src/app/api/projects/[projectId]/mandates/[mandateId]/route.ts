import { AccessConfigurationError } from "@/server/auth/cloudflare-access";
import { RequestAuthorizationError, withAuthenticatedActor } from "@/server/auth/authenticated-actor";
import { validateMandateData } from "@/server/mandate-data";
import { mandateDataSha256 } from "@/server/mandate-pdf";
import { logFailure } from "@/server/http/log-failure";
import { readUtf8Body, RequestBodyError } from "@/server/http/request-body";
import { appendAuditEvent, isUuid, LedgerRequestError, requireOwnedWorkspace } from "@/server/ledger/repository";

export const runtime = "nodejs";
type Context = { params: Promise<{ projectId: string; mandateId: string }> };

export async function PATCH(request: Request, { params }: Context) {
  try {
    const { projectId, mandateId } = await params;
    if (!isUuid(projectId) || !isUuid(mandateId)) throw new LedgerRequestError("Mandat introuvable.", 404);
    const body = await readBody(request);
    if (body.action !== "archive" && body.action !== "restore" && body.action !== "ready_to_sign" && body.action !== "review_amount" && body.action !== "edit") {
      throw new LedgerRequestError("Action de mandat invalide.", 422);
    }
    const result = await withAuthenticatedActor(request, async (client, _identity, actorId) => {
      const row = await client.query<{ workspace_id: string; source_document_id: string | null; archived_at: string | null; lifecycle_status: string; content_sha256: string; title: string }>(
        "SELECT workspace_id, source_document_id, archived_at, lifecycle_status, content_sha256, title FROM app.project_mandate WHERE id = $1 AND project_id = $2 FOR UPDATE",
        [mandateId, projectId],
      );
      const mandate = row.rows[0];
      if (!mandate) throw new LedgerRequestError("Mandat introuvable.", 404);
      await requireOwnedWorkspace(client, mandate.workspace_id);
      if (body.action === "edit") {
        if (typeof body.title !== "string" || !body.title.trim() || body.title.trim().length > 200) {
          throw new LedgerRequestError("Le titre du mandat est invalide.", 422);
        }
        const title = body.title.trim();
        const mandateData = validateMandateData(body.mandateData);
        const contentSha256 = mandateDataSha256(mandateData);
        if (mandate.source_document_id || mandate.archived_at || !["draft", "ready_to_sign"].includes(mandate.lifecycle_status)) {
          throw new LedgerRequestError("Seul un mandat généré actif et non signé peut être modifié.", 409);
        }
        const updated = await client.query(
          `UPDATE app.project_mandate SET title = $3, mandate_data = $4::jsonb, content_sha256 = $5,
             lifecycle_status = 'draft'
           WHERE id = $1 AND project_id = $2 AND archived_at IS NULL AND source_document_id IS NULL
             AND lifecycle_status IN ('draft', 'ready_to_sign')
             AND NOT EXISTS (SELECT 1 FROM app.project_mandate_signature WHERE mandate_id = $1)
           RETURNING id`, [mandateId, projectId, title, JSON.stringify(mandateData), contentSha256],
        );
        if (!updated.rows[0]) throw new LedgerRequestError("Ce mandat a été signé, archivé ou son état a changé. Il ne peut plus être modifié.", 409);
        await appendAuditEvent(client, mandate.workspace_id, actorId, "project_mandate_updated", mandateId,
          { previousTitle: mandate.title, previousContentSha256: mandate.content_sha256, title, contentSha256 }, "project_mandate");
        return { action: body.action };
      }
      if (body.action === "review_amount") {
        if (!mandate.source_document_id || !Number.isSafeInteger(body.amountLimitCents) || Number(body.amountLimitCents) <= 0) {
          throw new LedgerRequestError("Un plafond positif est requis pour valider le montant OCR.", 422);
        }
        const updated = await client.query(
          `UPDATE app.project_mandate SET amount_limit_cents = $3,
             amount_limit_review_status = 'confirmed', amount_limit_reviewed_at = now(), amount_limit_reviewed_by = $4
           WHERE id = $1 AND project_id = $2 AND archived_at IS NULL
           RETURNING id`, [mandateId, projectId, body.amountLimitCents, actorId],
        );
        if (!updated.rows[0]) throw new LedgerRequestError("Mandat introuvable ou archivé.", 404);
        await appendAuditEvent(client, mandate.workspace_id, actorId, "project_mandate_amount_reviewed", mandateId,
          { amountLimitCents: Number(body.amountLimitCents), source: "human_review" }, "project_mandate");
        return { action: body.action };
      }
      if (body.action === "ready_to_sign") {
        if (mandate.source_document_id || mandate.archived_at) throw new LedgerRequestError("Seul un brouillon actif peut être préparé à la signature.", 409);
        const updated = await client.query(
          `UPDATE app.project_mandate SET lifecycle_status = 'ready_to_sign'
           WHERE id = $1 AND project_id = $2 AND archived_at IS NULL
             AND NOT EXISTS (SELECT 1 FROM app.project_mandate_signature WHERE mandate_id = $1)
           RETURNING id`, [mandateId, projectId],
        );
        if (!updated.rows[0]) throw new LedgerRequestError("Le mandat a déjà été signé ou archivé.", 409);
        await appendAuditEvent(client, mandate.workspace_id, actorId, "project_mandate_ready_to_sign", mandateId, {}, "project_mandate");
        return { action: body.action };
      }
      const archiving = body.action === "archive";
      const updated = await client.query(
        `UPDATE app.project_mandate SET archived_at = CASE WHEN $3 THEN now() ELSE NULL END,
         archived_by = CASE WHEN $3 THEN $4::uuid ELSE NULL END
         WHERE id = $1 AND project_id = $2 AND (($3 AND archived_at IS NULL) OR (NOT $3 AND archived_at IS NOT NULL))
         RETURNING id`, [mandateId, projectId, archiving, actorId],
      );
      if (!updated.rows[0]) throw new LedgerRequestError("L’état du mandat a changé. Actualisez la liste.", 409);
      await appendAuditEvent(client, mandate.workspace_id, actorId, archiving ? "project_mandate_archived" : "project_mandate_restored",
        mandateId, { retainedPdfAndSignatures: true }, "project_mandate");
      return { action: body.action };
    });
    return Response.json(result, { headers: { "Cache-Control": "private, no-store" } });
  } catch (error) { return errorResponse(error); }
}

async function readBody(request: Request) {
  const text = await readUtf8Body(request, 32 * 1024);
  try { const body: unknown = JSON.parse(text); if (!body || typeof body !== "object" || Array.isArray(body)) throw new Error(); return body as Record<string, unknown>; }
  catch { throw new LedgerRequestError("Corps JSON invalide.", 400); }
}
function errorResponse(error: unknown) {
  if (error instanceof RequestBodyError || error instanceof LedgerRequestError || error instanceof RequestAuthorizationError) return Response.json({ error: error.message }, { status: error.status });
  if (error instanceof AccessConfigurationError) return Response.json({ error: "Authentication is not configured." }, { status: 503 });
  logFailure("Mandate update failed.", error);
  return Response.json({ error: "Le mandat n’a pas pu être modifié." }, { status: 503 });
}
