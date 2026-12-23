import "server-only";

import type { PoolClient } from "pg";

export type RereadCandidate = {
  id: string; documentId: string; supplierName: string; invoiceNumber: string | null; invoiceDate: string | null; totalCents: number;
};

/** A line that a person confirmed, excluded or edited. Such an invoice is never read again by the batch, here or when the reading is stored. */
export const REVIEWED_LINE_SQL = "(l.review_status <> 'needs_review' OR l.updated_at > l.created_at)";

/** The invoices of the workspace a batch reading may send to the agent: those without lines, or all of them, minus those with a reviewed line. */
export async function listRereadCandidates(client: PoolClient, workspaceId: string, scope: "missing" | "all") {
  const result = await client.query<RereadCandidate & { reviewed: boolean }>(
    `SELECT i.id, i.invoice_document_id AS "documentId", i.supplier_name AS "supplierName", i.invoice_number AS "invoiceNumber",
            i.invoice_date::text AS "invoiceDate", i.invoice_total_cents::float8 AS "totalCents",
            COALESCE(bool_or(${REVIEWED_LINE_SQL}), false) AS reviewed
     FROM app.supplier_invoice i
     LEFT JOIN app.invoice_line_item l ON l.workspace_id = i.workspace_id AND l.invoice_id = i.id
     WHERE i.workspace_id = $1 AND i.deleted_at IS NULL
     GROUP BY i.id
     HAVING $2 = 'all' OR count(l.id) = 0 OR COALESCE(bool_or(${REVIEWED_LINE_SQL}), false)
     ORDER BY i.invoice_date NULLS LAST, i.created_at, i.id`, [workspaceId, scope],
  );
  return {
    invoices: result.rows.filter((row) => !row.reviewed).map((row) => ({
      id: row.id, documentId: row.documentId, supplierName: row.supplierName, invoiceNumber: row.invoiceNumber, invoiceDate: row.invoiceDate, totalCents: row.totalCents,
    })),
    reviewedCount: result.rows.filter((row) => row.reviewed).length,
  };
}
