import "server-only";

import type { PoolClient } from "pg";

/** The entries of one year, for the accounting page and for the files copied to OneDrive. */
export async function listYearEntries(client: PoolClient, workspaceId: string, year: number, archivedOnly = false) {
  const result = await client.query<{
    id: string;
    tax_year: number;
    occurred_on: string;
    entry_type: "income" | "expense";
    description: string;
    category_code: string | null;
    category_label: string | null;
    amount_cents: string;
    administrative_amount_cents: string;
    internal_only_cents: string;
    currency: "EUR";
    building_ref: string;
    unit_ref: string | null;
    document_ref: string | null;
    review_status: "needs_review" | "draft" | "confirmed" | "excluded";
    linked_invoice_payment: boolean;
    linked_project_refund: boolean;
    paid_by: "owner" | "mandatary" | "other" | null;
    archived_at: string | null;
    documents: Array<{ id: string; originalFilename: string }>;
    allocations: Array<{ categoryCode: string; categoryLabel: string | null; amountCents: number }>;
  }>(
    `SELECT e.external_reference AS id, e.tax_year, e.occurred_on::text,
            e.entry_type, e.description, e.category_code_snapshot AS category_code,
            c.label AS category_label,
            e.amount_cents::text, e.administrative_amount_cents::text,
            e.internal_only_cents::text, e.currency,
            e.building_id::text AS building_ref, u.unit_ref,
            e.document_reference_snapshot AS document_ref, e.review_status,
            e.archived_at::text,
            (SELECT ip.paid_by FROM app.invoice_payment ip WHERE ip.workspace_id = e.workspace_id AND ip.financial_entry_id = e.id) AS paid_by,
            EXISTS (SELECT 1 FROM app.invoice_payment ip WHERE ip.workspace_id = e.workspace_id AND ip.financial_entry_id = e.id) AS linked_invoice_payment,
            EXISTS (SELECT 1 FROM app.project_movement pm WHERE pm.workspace_id = e.workspace_id AND pm.financial_entry_id = e.id) AS linked_project_refund,
            COALESCE((
              SELECT json_agg(json_build_object('id', d.id, 'originalFilename', d.original_filename,
                'invoiceId', (SELECT i.id FROM app.supplier_invoice i WHERE i.workspace_id = d.workspace_id AND i.invoice_document_id = d.id AND i.deleted_at IS NULL LIMIT 1),
                'projectId', (SELECT pd.project_id FROM app.project_document pd WHERE pd.workspace_id = d.workspace_id AND pd.document_id = d.id ORDER BY pd.created_at, pd.project_id LIMIT 1)
              ) ORDER BY d.created_at)
              FROM app.entry_document ed
              JOIN app.stored_document d ON d.workspace_id = ed.workspace_id AND d.id = ed.document_id
              WHERE ed.workspace_id = e.workspace_id AND ed.entry_id = e.id
            ), '[]'::json) AS documents,
            COALESCE((
              SELECT json_agg(json_build_object('categoryCode', a.category_code_snapshot, 'categoryLabel', ac.label, 'amountCents', a.amount_cents) ORDER BY a.position)
              FROM app.financial_entry_allocation a
              LEFT JOIN app.category ac ON ac.workspace_id = a.workspace_id AND ac.id = a.category_id
              WHERE a.workspace_id = e.workspace_id AND a.entry_id = e.id
            ), '[]'::json) AS allocations
     FROM app.financial_entry e
     LEFT JOIN app.category c ON c.workspace_id = e.workspace_id
       AND c.code = e.category_code_snapshot AND c.entry_type = e.entry_type AND c.active
     LEFT JOIN app.unit u ON u.workspace_id = e.workspace_id AND u.id = e.unit_id
     WHERE e.workspace_id = $1 AND e.tax_year = $2
       AND (($3::boolean AND e.archived_at IS NOT NULL) OR (NOT $3::boolean AND e.archived_at IS NULL))
     ORDER BY e.occurred_on, e.external_reference`,
    [workspaceId, year, archivedOnly],
  );

  return result.rows.map((row) => ({
    id: row.id,
    taxYear: row.tax_year,
    occurredOn: row.occurred_on,
    entryType: row.entry_type,
    description: row.description,
    categoryCode: row.category_code,
    categoryLabel: row.category_label,
    amountCents: safeDatabaseCents(row.amount_cents),
    administrativeAmountCents: safeDatabaseCents(row.administrative_amount_cents),
    internalOnlyCents: safeDatabaseCents(row.internal_only_cents),
    currency: row.currency,
    buildingRef: row.building_ref,
    unitRef: row.unit_ref,
    documentRef: row.document_ref,
    documents: row.documents,
    allocations: row.allocations,
    reviewStatus: row.review_status,
    linkedInvoicePayment: row.linked_invoice_payment,
    linkedProjectMovement: row.linked_project_refund,
    paidBy: row.paid_by,
    archivedAt: row.archived_at,
  }));
}

function safeDatabaseCents(value: string) {
  const cents = Number(value);
  if (!Number.isSafeInteger(cents) || cents < 0) {
    throw new Error("Stored accounting amount is outside the supported range.");
  }
  return cents;
}
