import { AccessConfigurationError } from "@/server/auth/cloudflare-access";
import { RequestAuthorizationError, withAuthenticatedActor } from "@/server/auth/authenticated-actor";
import { logFailure } from "@/server/http/log-failure";
import { readUtf8Body, RequestBodyError } from "@/server/http/request-body";
import { appendAuditEvent, isUuid, LedgerRequestError, requireOwnedWorkspace } from "@/server/ledger/repository";

export const runtime = "nodejs";
type Context = { params: Promise<{ projectId: string; invoiceId: string }> };

export async function PATCH(request: Request, { params }: Context) {
  try {
    const { projectId, invoiceId } = await params;
    if (!isUuid(projectId) || !isUuid(invoiceId)) throw new LedgerRequestError("Facture introuvable.", 404);
    const body = await readBody(request);
    if (body.action !== "confirm_review" && body.action !== "set_receipted") throw new LedgerRequestError("Action de facture invalide.", 422);
    if (body.action === "set_receipted" && typeof body.receipted !== "boolean") throw new LedgerRequestError("Indication « acquittée » invalide.", 422);
    const visibleFields = body.action === "confirm_review" ? parseVisibleFields(body.visibleFields) : null;

    const result = await withAuthenticatedActor(request, async (client, _identity, actorId) => {
      const project = await client.query<{ workspace_id: string }>(
        "SELECT workspace_id FROM app.construction_project WHERE id = $1", [projectId],
      );
      if (!project.rows[0]) throw new LedgerRequestError("Chantier introuvable.", 404);
      const workspaceId = await requireOwnedWorkspace(client, project.rows[0].workspace_id);
      const invoice = await client.query<{
        supplier_name: string; invoice_number: string | null; invoice_date: string | null;
        invoice_total_cents: string; extraction_status: "needs_review" | "confirmed"; receipted: boolean;
      }>(
        `SELECT i.supplier_name, i.invoice_number, i.invoice_date::text AS invoice_date, i.invoice_total_cents::text, i.extraction_status, i.receipted
         FROM app.supplier_invoice i
         JOIN app.project_document d ON d.workspace_id = i.workspace_id AND d.document_id = i.invoice_document_id
         WHERE i.workspace_id = $1 AND d.project_id = $2 AND i.id = $3 AND i.deleted_at IS NULL
         FOR UPDATE OF i`, [workspaceId, projectId, invoiceId],
      );
      const row = invoice.rows[0];
      if (!row) throw new LedgerRequestError("Facture introuvable dans ce chantier.", 404);
      if (!visibleFields) {
        const receipted = body.receipted as boolean;
        if (row.receipted === receipted) return { receipted, changed: false };
        await client.query("UPDATE app.supplier_invoice SET receipted = $3 WHERE workspace_id = $1 AND id = $2", [workspaceId, invoiceId, receipted]);
        await appendAuditEvent(client, workspaceId, actorId, "project_invoice_receipted_changed", invoiceId, { receipted }, "supplier_invoice");
        return { receipted, changed: true };
      }
      if (row.extraction_status === "confirmed") return { extractionStatus: "confirmed" as const, alreadyConfirmed: true };
      if (row.supplier_name !== visibleFields.supplierName || row.invoice_number !== visibleFields.invoiceNumber
        || row.invoice_date !== visibleFields.invoiceDate || Number(row.invoice_total_cents) !== visibleFields.totalCents) {
        throw new LedgerRequestError("Les données de la facture ont changé. Actualisez le chantier avant de les vérifier.", 409);
      }

      await client.query(
        "UPDATE app.supplier_invoice SET extraction_status = 'confirmed' WHERE workspace_id = $1 AND id = $2",
        [workspaceId, invoiceId],
      );
      await appendAuditEvent(client, workspaceId, actorId, "project_invoice_review_confirmed", invoiceId, {
        reviewedFields: "supplierName,invoiceNumber,invoiceDate,totalCents",
        totalCents: row.invoice_total_cents,
      }, "supplier_invoice");
      return { extractionStatus: "confirmed" as const, alreadyConfirmed: false };
    });
    return json(result);
  } catch (error) {
    if (error instanceof RequestBodyError) return json({ error: error.message }, error.status);
    if (error instanceof LedgerRequestError || error instanceof RequestAuthorizationError) return json({ error: error.message }, error.status);
    if (error instanceof AccessConfigurationError) return json({ error: "Authentication is not configured." }, 503);
    logFailure("Project invoice update failed.", error);
    return json({ error: "La modification de la facture n’a pas pu être enregistrée." }, 503);
  }
}

function parseVisibleFields(value: unknown) {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new LedgerRequestError("Données visibles de facture invalides.", 422);
  const fields = value as Record<string, unknown>;
  const nullableText = (item: unknown, maxLength: number, label: string) => {
    if (item === null) return null;
    if (typeof item !== "string" || item.length > maxLength || item.includes("\0")) throw new LedgerRequestError(`${label} invalide.`, 422);
    return item;
  };
  if (typeof fields.supplierName !== "string" || !fields.supplierName.trim() || fields.supplierName.length > 300 || fields.supplierName.includes("\0")) {
    throw new LedgerRequestError("Fournisseur invalide.", 422);
  }
  const invoiceDate = nullableText(fields.invoiceDate, 10, "Date de facture");
  if (invoiceDate !== null && !/^\d{4}-\d{2}-\d{2}$/.test(invoiceDate)) throw new LedgerRequestError("Date de facture invalide.", 422);
  if (!Number.isSafeInteger(fields.totalCents) || Number(fields.totalCents) <= 0) throw new LedgerRequestError("Total de facture invalide.", 422);
  return {
    supplierName: fields.supplierName,
    invoiceNumber: nullableText(fields.invoiceNumber, 200, "Référence de facture"),
    invoiceDate,
    totalCents: Number(fields.totalCents),
  };
}

async function readBody(request: Request) {
  const text = await readUtf8Body(request, 8 * 1024);
  let value: unknown;
  try { value = JSON.parse(text); } catch { throw new LedgerRequestError("Corps JSON invalide.", 400); }
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new LedgerRequestError("Corps JSON invalide.", 400);
  return value as Record<string, unknown>;
}

function json(value: unknown, status = 200) {
  return Response.json(value, { status, headers: { "Cache-Control": "private, no-store" } });
}
