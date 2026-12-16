import { AccessConfigurationError } from "@/server/auth/cloudflare-access";
import { RequestAuthorizationError, withAuthenticatedActor } from "@/server/auth/authenticated-actor";
import { errorResponse as jsonErrorResponse, isIsoDate, optionalText, readJsonObject, requiredText } from "@/server/http/json-route";
import { correctInvoice } from "@/server/ledger/corrections";
import { appendAuditEvent, isUuid, LedgerRequestError, requireOwnedWorkspace } from "@/server/ledger/repository";

export const runtime = "nodejs";
type RouteContext = { params: Promise<{ invoiceId: string }> };

export async function PATCH(request: Request, { params }: RouteContext) {
  try {
    const { invoiceId } = await params;
    if (!isUuid(invoiceId)) throw new LedgerRequestError("Facture introuvable.", 404);
    const body = await readJsonObject(request);
    const invoiceDate = body.invoiceDate == null || body.invoiceDate === "" ? null : body.invoiceDate;
    if (invoiceDate !== null && !isIsoDate(invoiceDate)) throw new LedgerRequestError("Date de facture invalide.", 422);
    if (!Number.isSafeInteger(body.totalCents) || Number(body.totalCents) <= 0) throw new LedgerRequestError("Le total doit être positif et en centimes.", 422);
    const fields = {
      supplierName: requiredText(body.supplierName, 300, "Fournisseur"),
      invoiceNumber: optionalText(body.invoiceNumber, 120, "Numéro de facture"),
      invoiceDate,
      totalCents: Number(body.totalCents),
    };
    await withAuthenticatedActor(request, async (client, _identity, actorId) => {
      const workspaceId = await requireOwnedWorkspace(client, body.workspaceId);
      await correctInvoice(client, workspaceId, actorId, invoiceId, fields);
    });
    return json({ ...fields, reviewStatus: "confirmed" });
  } catch (error) { return jsonErrorResponse(error, "La facture n’a pas pu être corrigée."); }
}

export async function DELETE(request: Request, { params }: RouteContext) {
  try {
    const { invoiceId } = await params;
    if (!isUuid(invoiceId)) throw new LedgerRequestError("Facture introuvable.", 404);
    await withAuthenticatedActor(request, async (client, _identity, actorId) => {
      const invoice = await client.query<{ workspace_id: string; deleted_at: string | null }>(
        `SELECT workspace_id, deleted_at FROM app.supplier_invoice WHERE id = $1 FOR UPDATE`, [invoiceId],
      );
      const row = invoice.rows[0];
      if (!row) throw new LedgerRequestError("Facture introuvable.", 404);
      const workspaceId = await requireOwnedWorkspace(client, row.workspace_id);
      if (row.deleted_at) throw new LedgerRequestError("Cette facture est déjà supprimée.", 409);

      const dependencies = await client.query<{ payments: string; movements: string; entries: string }>(
        `SELECT
           (SELECT count(*) FROM app.invoice_payment p WHERE p.workspace_id = $1 AND p.invoice_id = $2)::text AS payments,
           (SELECT count(*) FROM app.project_movement m WHERE m.workspace_id = $1 AND m.invoice_id = $2)::text AS movements,
           (SELECT count(*) FROM app.financial_entry e WHERE e.workspace_id = $1 AND (
             e.id = (SELECT i.entry_id FROM app.supplier_invoice i WHERE i.workspace_id = $1 AND i.id = $2)
             OR e.id IN (SELECT p.financial_entry_id FROM app.invoice_payment p
                         WHERE p.workspace_id = $1 AND p.invoice_id = $2 AND p.financial_entry_id IS NOT NULL)
           ))::text AS entries`, [workspaceId, invoiceId],
      );
      const related = dependencies.rows[0];
      if (Number(related.payments) || Number(related.movements) || Number(related.entries)) {
        throw new LedgerRequestError(
          "Suppression impossible : cette facture est liée à un paiement, un mouvement ou une écriture comptable. Annulez d’abord ses paiements et remboursements.", 409,
        );
      }
      const deleted = await client.query(
        `UPDATE app.supplier_invoice SET deleted_at = now(), deleted_by = $3
         WHERE workspace_id = $1 AND id = $2 AND deleted_at IS NULL`, [workspaceId, invoiceId, actorId],
      );
      if (!deleted.rowCount) throw new LedgerRequestError("Cette facture a déjà été supprimée.", 409);
      await appendAuditEvent(client, workspaceId, actorId, "accounting_invoice_deleted", invoiceId,
        { logical: true }, "supplier_invoice");
    });
    return json({ deleted: true });
  } catch (error) { return errorResponse(error); }
}

export async function POST(request: Request, { params }: RouteContext) {
  try {
    const { invoiceId } = await params;
    if (!isUuid(invoiceId)) throw new LedgerRequestError("Facture introuvable.", 404);
    await withAuthenticatedActor(request, async (client, _identity, actorId) => {
      const invoice = await client.query<{ workspace_id: string; deleted_at: string | null }>(
        `SELECT workspace_id, deleted_at FROM app.supplier_invoice WHERE id = $1 FOR UPDATE`, [invoiceId],
      );
      const row = invoice.rows[0];
      if (!row) throw new LedgerRequestError("Facture introuvable.", 404);
      const workspaceId = await requireOwnedWorkspace(client, row.workspace_id);
      if (!row.deleted_at) throw new LedgerRequestError("Cette facture est déjà active.", 409);
      await client.query(
        `UPDATE app.supplier_invoice SET deleted_at = NULL, deleted_by = NULL WHERE workspace_id = $1 AND id = $2`,
        [workspaceId, invoiceId],
      );
      await appendAuditEvent(client, workspaceId, actorId, "accounting_invoice_restored", invoiceId,
        { logical: true }, "supplier_invoice");
    });
    return json({ restored: true });
  } catch (error) { return errorResponse(error); }
}

function json(value: unknown, status = 200) { return Response.json(value, { status, headers: { "Cache-Control": "private, no-store" } }); }
function errorResponse(error: unknown) {
  if (error instanceof LedgerRequestError || error instanceof RequestAuthorizationError) return json({ error: error.message }, error.status);
  if (error instanceof AccessConfigurationError) return json({ error: "Authentication is not configured." }, 503);
  console.error("Accounting invoice deletion failed.");
  return json({ error: "La facture n'a pas pu être supprimée." }, 503);
}
