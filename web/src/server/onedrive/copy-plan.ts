import "server-only";

import { createHash } from "node:crypto";
import type { PoolClient } from "pg";
import { freePath, pathKey, storageName } from "../../../../packages/domain/src/storage-names.js";
import { annualLedgerFile } from "./ledger-file";

export type FileContent =
  | { kind: "document"; objectKey: string; byteSize: number; sha256: string }
  | { kind: "mandate"; mandateId: string }
  | { kind: "ledger"; bytes: Uint8Array }
  | { kind: "unusable"; reason: string };
/** `known` is the copy already made. The owner asked to check that it is still there. */
export type PlannedFile = { key: string; path: string; distinctId: string; known: { remoteId: string; sha256: string } | null; content: FileContent };

type Source = {
  key: string; id: string; day: string; label: string; folder: string | null; mediaType: string;
  objectKey: string | null; byteSize: string | null; sha256: string | null; path: string | null; remoteId: string | null; copiedSha256: string | null;
};

const EXTENSIONS: Record<string, string> = { "application/pdf": ".pdf", "image/jpeg": ".jpg", "image/png": ".png", "image/webp": ".webp" };

/**
 * Lists what is not in OneDrive yet. A document used in several places is copied once, under its most telling role.
 * A file already copied keeps its path even when the invoice or the project is renamed later.
 */
export async function planCopy(client: PoolClient, workspaceId: string): Promise<PlannedFile[]> {
  const sources = await client.query<Source>(
    `WITH invoice AS (
       SELECT i.*, (SELECT pd.project_id FROM app.project_document pd WHERE pd.workspace_id = i.workspace_id AND pd.document_id = i.invoice_document_id
                    ORDER BY pd.created_at, pd.project_id LIMIT 1) AS project_id
       FROM app.supplier_invoice i WHERE i.workspace_id = $1 AND i.deleted_at IS NULL
     ), role AS (
       SELECT 1 AS priority, invoice_document_id AS document_id, invoice_date AS day, concat_ws(' - ', 'Facture', supplier_name, invoice_number) AS label, building_id, project_id FROM invoice
       UNION ALL SELECT 2, p.proof_document_id, p.paid_on, concat_ws(' - ', 'Preuve de paiement', i.supplier_name, i.invoice_number), i.building_id, i.project_id
         FROM app.invoice_payment p JOIN invoice i ON i.id = p.invoice_id WHERE p.workspace_id = $1 AND p.proof_document_id IS NOT NULL
       UNION ALL SELECT 3, m.evidence_document_id, m.occurred_on, CASE m.movement_type WHEN 'advance' THEN 'Preuve d’avance' WHEN 'supplier_payment' THEN 'Preuve de paiement'
           WHEN 'reimbursement' THEN 'Preuve de remboursement' WHEN 'supplier_refund' THEN 'Preuve de remboursement fournisseur' ELSE 'Preuve de restitution' END, NULL, m.project_id
         FROM app.project_movement m WHERE m.workspace_id = $1 AND m.evidence_document_id IS NOT NULL
       UNION ALL SELECT 4, ed.document_id, e.occurred_on, concat_ws(' - ', 'Justificatif', left(e.description, 200)), e.building_id, NULL
         FROM app.entry_document ed JOIN app.financial_entry e ON e.workspace_id = ed.workspace_id AND e.id = ed.entry_id WHERE ed.workspace_id = $1 AND e.archived_at IS NULL
       UNION ALL SELECT 5, m.source_document_id, m.created_at::date, concat_ws(' - ', 'Mandat', m.title), NULL, m.project_id
         FROM app.project_mandate m WHERE m.workspace_id = $1 AND m.source_document_id IS NOT NULL AND m.archived_at IS NULL
     ), source AS (
       (SELECT DISTINCT ON (d.id) 'document:' || d.id AS key, d.id, COALESCE(r.day, d.created_at::date) AS day, r.label, r.building_id, r.project_id,
               d.media_type, d.object_key, d.byte_size, d.sha256, d.created_at
        FROM role r JOIN app.stored_document d ON d.workspace_id = $1 AND d.id = r.document_id
        ORDER BY d.id, r.priority, r.day, r.label)
       UNION ALL SELECT 'mandate:' || m.id, m.id, m.created_at::date, concat_ws(' - ', 'Mandat signé', m.title), NULL, m.project_id,
               'application/pdf', NULL, NULL, NULL, m.created_at
        FROM app.project_mandate m WHERE m.workspace_id = $1 AND m.source_document_id IS NULL AND m.archived_at IS NULL
          AND (SELECT count(*) FROM app.project_mandate_signature s WHERE s.mandate_id = m.id) = 2
     )
     SELECT s.key, s.id, s.day::text, s.label, s.media_type AS "mediaType", s.object_key AS "objectKey", s.byte_size::text AS "byteSize", s.sha256,
            COALESCE('Chantier ' || p.name, b.label) AS folder, c.path, c.remote_item_id AS "remoteId", c.sha256 AS "copiedSha256"
     FROM source s
     LEFT JOIN app.construction_project p ON p.workspace_id = $1 AND p.id = s.project_id
     LEFT JOIN app.building_address b ON b.workspace_id = $1 AND b.id = s.building_id
     LEFT JOIN app.external_storage_item c ON c.workspace_id = $1 AND c.item_key = s.key
     WHERE c.item_key IS NULL OR c.needs_check
     ORDER BY s.day, s.created_at, s.id`, [workspaceId],
  );
  const copied = await client.query<{ path: string }>("SELECT path FROM app.external_storage_item WHERE workspace_id = $1", [workspaceId]);
  const taken = new Set(copied.rows.map(({ path }) => pathKey(path)));
  const files = sources.rows.map((source): PlannedFile => {
    const distinctId = source.id.slice(0, 8);
    const folder = `${source.day.slice(0, 4)}/${storageName(source.folder ?? "", "Sans bien")}`;
    return {
      key: source.key, distinctId,
      path: source.path ?? freePath(taken, folder, storageName(`${source.day} - ${source.label}`, source.day, 140), EXTENSIONS[source.mediaType] ?? "", distinctId),
      known: source.remoteId && source.copiedSha256 ? { remoteId: source.remoteId, sha256: source.copiedSha256 } : null,
      content: source.objectKey ? { kind: "document", objectKey: source.objectKey, byteSize: Number(source.byteSize), sha256: source.sha256! } : { kind: "mandate", mandateId: source.id },
    };
  });
  return [...files, ...await planLedgers(client, workspaceId)];
}

/** A year whose entries were all archived keeps its ledger file, which then becomes empty. */
async function planLedgers(client: PoolClient, workspaceId: string) {
  const years = await client.query<{ year: number; remoteId: string | null; sha256: string | null; needsCheck: boolean | null }>(
    `SELECT y.year, c.remote_item_id AS "remoteId", c.sha256, c.needs_check AS "needsCheck"
     FROM (SELECT tax_year::int AS year FROM app.financial_entry WHERE workspace_id = $1 AND archived_at IS NULL
           UNION SELECT split_part(item_key, ':', 2)::int FROM app.external_storage_item WHERE workspace_id = $1 AND item_key LIKE 'ledger:%') y
     LEFT JOIN app.external_storage_item c ON c.workspace_id = $1 AND c.item_key = 'ledger:' || y.year
     ORDER BY y.year`, [workspaceId],
  );
  const files: PlannedFile[] = [];
  for (const { year, remoteId, sha256, needsCheck } of years.rows) {
    const file = { key: `ledger:${year}`, path: `${year}/Registre ${year}.csv`, distinctId: String(year) };
    const bytes = await annualLedgerFile(client, workspaceId, year).catch((error: unknown) => {
      // The export refuses a label that a spreadsheet would run as a formula. The other files must still be copied.
      if (error instanceof TypeError || error instanceof RangeError) return null;
      throw error;
    });
    if (!bytes) {
      files.push({ ...file, known: null, content: { kind: "unusable", reason: "Une écriture a un libellé qui commence par « - », « + », « = » ou « @ »." } });
      continue;
    }
    const unchanged = sha256 === sha256Hex(bytes);
    if (unchanged && !needsCheck) continue;
    files.push({ ...file, known: unchanged && remoteId ? { remoteId, sha256 } : null, content: { kind: "ledger", bytes } });
  }
  return files;
}

export function sha256Hex(bytes: Uint8Array) {
  return createHash("sha256").update(bytes).digest("hex");
}
