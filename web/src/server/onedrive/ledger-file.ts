import "server-only";

import type { PoolClient } from "pg";
import { serializeAnnualLedgerCsv } from "../../../../packages/domain/src/annual-csv.js";

/** The yearly ledger as it is copied to OneDrive. Same content as the CSV export of the accounting page. */
export async function annualLedgerFile(client: PoolClient, workspaceId: string, year: number): Promise<Uint8Array> {
  const entries = await client.query<{
    id: string; taxYear: number; occurredOn: string; entryType: string; description: string; categoryCode: string | null;
    amountCents: string; administrativeAmountCents: string; internalOnlyCents: string; currency: string;
    buildingRef: string; unitRef: string | null; documentRef: string | null; reviewStatus: string;
  }>(
    `SELECT e.external_reference AS id, e.tax_year AS "taxYear", e.occurred_on::text AS "occurredOn", e.entry_type AS "entryType",
            e.description, e.category_code_snapshot AS "categoryCode", e.amount_cents::text AS "amountCents",
            e.administrative_amount_cents::text AS "administrativeAmountCents", e.internal_only_cents::text AS "internalOnlyCents",
            e.currency, e.building_id::text AS "buildingRef", u.unit_ref AS "unitRef",
            e.document_reference_snapshot AS "documentRef", e.review_status AS "reviewStatus"
     FROM app.financial_entry e
     LEFT JOIN app.unit u ON u.workspace_id = e.workspace_id AND u.id = e.unit_id
     WHERE e.workspace_id = $1 AND e.tax_year = $2 AND e.archived_at IS NULL`, [workspaceId, year],
  );
  return Buffer.from(serializeAnnualLedgerCsv(year, entries.rows.map((entry) => ({
    ...entry, amountCents: Number(entry.amountCents), administrativeAmountCents: Number(entry.administrativeAmountCents), internalOnlyCents: Number(entry.internalOnlyCents),
  }))), "utf8");
}
