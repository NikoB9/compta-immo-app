import "server-only";

import type { PoolClient } from "pg";
import { serializeAnnualLedgerCsv, serializeReadableLedgerCsv } from "../../../../packages/domain/src/annual-csv.js";
import { listYearEntries } from "@/server/ledger/year-entries";

/** The two yearly files of the accounting page: one to read, one to import back. */
export async function annualLedgerFiles(client: PoolClient, workspaceId: string, year: number) {
  const entries = await listYearEntries(client, workspaceId, year);
  const buildings = await client.query<{ id: string; address: string }>(
    `SELECT id::text, concat_ws(', ', address_line1, concat_ws(' ', postal_code, locality)) AS address FROM app.building_address WHERE workspace_id = $1`, [workspaceId],
  );
  const addresses = new Map(buildings.rows.map(({ id, address }) => [id, address]));
  return {
    ledger: Buffer.from(serializeReadableLedgerCsv(year, entries, {
      propertyName: (id) => addresses.get(id) ?? "Bien inconnu",
      documentUrl: (id) => `${process.env.APP_BASE_URL?.replace(/\/$/, "") ?? ""}/api/documents/${id}`,
    }), "utf8"),
    backup: Buffer.from(serializeAnnualLedgerCsv(year, entries), "utf8"),
  };
}
