import { AccessConfigurationError } from "@/server/auth/cloudflare-access";
import { RequestAuthorizationError, withAuthenticatedActor } from "@/server/auth/authenticated-actor";
import { appendAuditEvent, isUuid, LedgerRequestError, requireOwnedWorkspace } from "@/server/ledger/repository";

export const runtime = "nodejs";
type RouteContext = { params: Promise<{ projectId: string; movementId: string }> };

export async function POST(request: Request, { params }: RouteContext) {
  try {
    const { projectId, movementId } = await params;
    if (!isUuid(projectId) || !isUuid(movementId)) throw new LedgerRequestError("Remboursement introuvable.", 404);
    const requestedInvoiceId = new URL(request.url).searchParams.get("invoiceId");
    if (requestedInvoiceId !== null && !isUuid(requestedInvoiceId)) throw new LedgerRequestError("Facture invalide.", 422);

    const result = await withAuthenticatedActor(request, async (client, _identity, actorId) => {
      const project = await client.query<{ workspace_id: string }>(
        "SELECT workspace_id FROM app.construction_project WHERE id = $1", [projectId],
      );
      const workspaceId = project.rows[0]?.workspace_id;
      if (!workspaceId) throw new LedgerRequestError("Chantier introuvable.", 404);
      await requireOwnedWorkspace(client, workspaceId);

      const movement = await client.query<{
        financial_entry_id: string | null;
        invoice_id: string | null;
        occurred_on: string;
        amount_cents: string;
        evidence_document_id: string | null;
        received_by: "owner" | "mandatary" | "other";
      }>(
        `SELECT financial_entry_id, invoice_id, occurred_on::text, amount_cents::text,
                evidence_document_id, received_by
         FROM app.project_movement
         WHERE workspace_id = $1 AND project_id = $2 AND id = $3 AND movement_type = 'supplier_refund'
         FOR UPDATE`,
        [workspaceId, projectId, movementId],
      );
      const refund = movement.rows[0];
      if (!refund) throw new LedgerRequestError("Remboursement introuvable dans ce chantier.", 404);
      if (refund.financial_entry_id) return { financialEntryId: refund.financial_entry_id, alreadyLinked: true };
      if (refund.invoice_id && requestedInvoiceId && refund.invoice_id !== requestedInvoiceId) {
        throw new LedgerRequestError("Ce remboursement est déjà lié à une autre facture.", 409);
      }
      const invoiceId = refund.invoice_id ?? requestedInvoiceId;
      if (!invoiceId) throw new LedgerRequestError("Choisissez la facture concernée par ce remboursement.", 409);

      const invoice = await client.query<{
        building_id: string | null;
        unit_id: string | null;
        supplier_name: string;
        invoice_number: string | null;
        invoice_document_id: string;
      }>(
        `SELECT i.building_id, i.unit_id, i.supplier_name, i.invoice_number, i.invoice_document_id
         FROM app.supplier_invoice i WHERE workspace_id = $1 AND id = $2 AND deleted_at IS NULL
           AND EXISTS (
             SELECT 1 FROM app.project_document d
             WHERE d.workspace_id = i.workspace_id AND d.project_id = $3 AND d.document_id = i.invoice_document_id
           )
         FOR UPDATE OF i`,
        [workspaceId, invoiceId, projectId],
      );
      const details = invoice.rows[0];
      if (!details) throw new LedgerRequestError("La facture liée à ce remboursement est introuvable.", 409);
      if (!details.building_id) throw new LedgerRequestError("Rattachez d’abord la facture à un bien.", 409);

      const balance = await client.query<{ paid: string; refunded: string }>(
        `SELECT (
           COALESCE((SELECT sum(amount_cents) FROM app.invoice_payment WHERE workspace_id = $1 AND invoice_id = $2), 0)
           + COALESCE((SELECT sum(amount_cents) FROM app.project_movement
             WHERE workspace_id = $1 AND invoice_id = $2 AND movement_type = 'supplier_payment' AND invoice_payment_id IS NULL), 0)
         )::text AS paid,
         COALESCE((SELECT sum(amount_cents) FROM app.project_movement
           WHERE workspace_id = $1 AND invoice_id = $2 AND movement_type = 'supplier_refund' AND id <> $3), 0)::text AS refunded`,
        [workspaceId, invoiceId, movementId],
      );
      if (BigInt(balance.rows[0].paid) - BigInt(balance.rows[0].refunded) < BigInt(refund.amount_cents)) {
        throw new LedgerRequestError("Le remboursement dépasse le montant payé restant sur cette facture.", 409);
      }

      const externalReference = `invoice-refund-${movementId}`;
      const priorEntry = await client.query<{ id: string }>(
        "SELECT id FROM app.financial_entry WHERE workspace_id = $1 AND external_reference = $2",
        [workspaceId, externalReference],
      );
      let financialEntryId = priorEntry.rows[0]?.id;
      if (!financialEntryId) {
        const inserted = await client.query<{ id: string }>(
          `INSERT INTO app.financial_entry (
            workspace_id, building_id, unit_id, external_reference, document_reference_snapshot,
            tax_year, occurred_on, entry_type, description, amount_cents,
            administrative_amount_cents, internal_only_cents, currency, review_status, created_by
          ) VALUES ($1, $2, $3, $4, $5, extract(year FROM $6::date)::smallint, $6, 'income', $7,
            $8, $8, 0, 'EUR', 'needs_review', $9) RETURNING id`,
          [workspaceId, details.building_id, details.unit_id, externalReference, invoiceId,
            refund.occurred_on, `Remboursement fournisseur ${details.supplier_name}${details.invoice_number ? ` n° ${details.invoice_number}` : ""}`,
            refund.amount_cents, actorId],
        );
        financialEntryId = inserted.rows[0].id;
        await appendAuditEvent(client, workspaceId, actorId, "supplier_refund_accounting_entry_created", financialEntryId,
          { projectId, movementId, invoiceId, amountCents: refund.amount_cents, receivedBy: refund.received_by }, "financial_entry");
      }

      await client.query(
        `INSERT INTO app.entry_document (workspace_id, entry_id, document_id)
         SELECT $1, $2, document_id FROM unnest($3::uuid[]) AS docs(document_id)
         ON CONFLICT DO NOTHING`,
        [workspaceId, financialEntryId, [...new Set([details.invoice_document_id, refund.evidence_document_id].filter((id): id is string => id !== null))]],
      );
      await client.query(
        "UPDATE app.project_movement SET invoice_id = $1, financial_entry_id = $2 WHERE workspace_id = $3 AND id = $4",
        [invoiceId, financialEntryId, workspaceId, movementId],
      );
      await appendAuditEvent(client, workspaceId, actorId, "supplier_refund_historical_reconciled", movementId,
        { projectId, previousInvoiceId: refund.invoice_id, invoiceId, financialEntryId, amountCents: refund.amount_cents }, "project_movement");
      return { financialEntryId, alreadyLinked: false };
    });

    return Response.json(result, { headers: { "Cache-Control": "private, no-store" } });
  } catch (error) {
    if (error instanceof LedgerRequestError) return jsonError(error.message, error.status);
    if (error instanceof RequestAuthorizationError) return jsonError(error.message, error.status);
    if (error instanceof AccessConfigurationError) return jsonError("L’authentification n’est pas configurée.", 503);
    console.error("Historical supplier refund reconciliation failed.");
    return jsonError("Le rapprochement du remboursement est temporairement indisponible.", 503);
  }
}

function jsonError(message: string, status: number) {
  return Response.json({ error: message }, { status, headers: { "Cache-Control": "private, no-store" } });
}
