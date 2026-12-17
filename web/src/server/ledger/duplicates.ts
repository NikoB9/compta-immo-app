import "server-only";

import type { PoolClient } from "pg";
import { findDuplicateInvoice, findMatchingExpense } from "../../../../packages/domain/src/duplicates.js";
import { LedgerRequestError } from "@/server/ledger/repository";

/** What the screen shows before the person decides to record the operation anyway. */
export type DuplicateNotice =
  | { kind: "invoice"; reason: "file" | "reference"; id: string; year: number; supplierName: string; invoiceNumber: string | null; invoiceDate: string | null; totalCents: number }
  | { kind: "entry"; id: string; year: number; description: string; occurredOn: string; amountCents: number };

type InvoiceCandidate = { supplierName: string; invoiceNumber: string | null; totalCents: number; sha256: string | null };

/**
 * Taken before the idempotency check. Without it, a retry sent while the first request still runs
 * would find the invoice of that first request and be reported as a duplicate.
 */
export async function lockInvoiceCreation(client: PoolClient, workspaceId: string) {
  await client.query("SELECT pg_advisory_xact_lock(hashtextextended('invoice-creation:' || $1, 0))", [workspaceId]);
}

export async function findInvoiceDuplicate(client: PoolClient, workspaceId: string, candidate: InvoiceCandidate): Promise<DuplicateNotice | null> {
  const existing = await client.query<{ id: string; year: number; supplierName: string; invoiceNumber: string | null; invoiceDate: string | null; totalCents: string; sha256: string }>(
    `SELECT i.id, extract(year FROM COALESCE(i.invoice_date, i.created_at::date))::int AS year, i.supplier_name AS "supplierName",
            i.invoice_number AS "invoiceNumber", i.invoice_date::text AS "invoiceDate", i.invoice_total_cents::text AS "totalCents", trim(d.sha256) AS sha256
     FROM app.supplier_invoice i
     JOIN app.stored_document d ON d.workspace_id = i.workspace_id AND d.id = i.invoice_document_id
     WHERE i.workspace_id = $1 AND i.deleted_at IS NULL AND (d.sha256 = $2 OR i.invoice_total_cents = $3)
     ORDER BY i.created_at, i.id`, [workspaceId, candidate.sha256, candidate.totalCents],
  );
  const found = findDuplicateInvoice(candidate, existing.rows.map((row) => ({ ...row, totalCents: Number(row.totalCents) })));
  if (!found) return null;
  const { id, year, supplierName, invoiceNumber, invoiceDate, totalCents } = found.invoice;
  return { kind: "invoice", reason: found.reason, id, year, supplierName, invoiceNumber, invoiceDate, totalCents };
}

export async function refuseDuplicateInvoice(client: PoolClient, workspaceId: string, candidate: InvoiceCandidate) {
  const duplicate = await findInvoiceDuplicate(client, workspaceId, candidate);
  if (duplicate) throw new LedgerRequestError("Cette facture semble déjà enregistrée.", 409, { duplicate });
}

/** Refuses a payment when an expense typed or imported by hand already looks like it. */
export async function refuseMatchingExpense(client: PoolClient, workspaceId: string, buildingId: string, payment: { paidOn: string; amountCents: number }) {
  const expenses = await client.query<{ id: string; year: number; description: string; occurredOn: string; amountCents: string }>(
    `SELECT e.external_reference AS id, e.tax_year::int AS year, e.description, e.occurred_on::text AS "occurredOn", e.amount_cents::text AS "amountCents"
     FROM app.financial_entry e
     WHERE e.workspace_id = $1 AND e.building_id = $2 AND e.amount_cents = $3 AND e.entry_type = 'expense'
       AND e.archived_at IS NULL AND e.review_status <> 'excluded'
       AND NOT EXISTS (SELECT 1 FROM app.invoice_payment p WHERE p.workspace_id = e.workspace_id AND p.financial_entry_id = e.id)
       AND NOT EXISTS (SELECT 1 FROM app.project_movement m WHERE m.workspace_id = e.workspace_id AND m.financial_entry_id = e.id)
     ORDER BY e.occurred_on, e.external_reference`, [workspaceId, buildingId, payment.amountCents],
  );
  const found = findMatchingExpense(payment, expenses.rows.map((row) => ({ ...row, amountCents: Number(row.amountCents) })));
  if (!found) return;
  const duplicate: DuplicateNotice = { kind: "entry", ...found };
  throw new LedgerRequestError("Une dépense du même montant existe déjà pour ce bien.", 409, { duplicate });
}
