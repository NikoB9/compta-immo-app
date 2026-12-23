import "server-only";

import type { PoolClient } from "pg";
import { optionalText, requiredText } from "@/server/http/json-route";
import { appendAuditEvent, isUuid, LedgerRequestError } from "@/server/ledger/repository";

export const REVIEW_NOTE_KINDS = ["omission", "input_error", "gap"] as const;
export const REVIEW_NOTE_STATUSES = ["open", "carried_forward", "closed"] as const;
export type ReviewNoteKind = typeof REVIEW_NOTE_KINDS[number];
export type ReviewNoteStatus = typeof REVIEW_NOTE_STATUSES[number];

export type ReviewNote = {
  id: string; taxYear: number; kind: ReviewNoteKind; body: string; amountCents: number | null; status: ReviewNoteStatus;
  entry: { ref: string; taxYear: number; description: string } | null;
  document: { id: string; originalFilename: string } | null;
  /** Null once the author is no longer in a workspace the reader owns: the user row is then hidden from the reader. */
  createdBy: string | null; createdAt: string; updatedBy: string | null; updatedAt: string;
};

type NoteFields = { kind: ReviewNoteKind; body: string; amountCents: number | null; entryRef: string | null; documentId: string | null; status: ReviewNoteStatus };

/** Reads what the form sends, for a new note as for a change. */
export function parseReviewNote(body: Record<string, unknown>): NoteFields {
  if (!REVIEW_NOTE_KINDS.includes(body.kind as ReviewNoteKind)) throw new LedgerRequestError("Choisissez le type de la note.", 422);
  const status = body.status ?? "open";
  if (!REVIEW_NOTE_STATUSES.includes(status as ReviewNoteStatus)) throw new LedgerRequestError("Suite donnée invalide.", 422);
  const amountCents = body.amountCents ?? null;
  if (amountCents !== null && (!Number.isSafeInteger(amountCents) || (amountCents as number) <= 0)) throw new LedgerRequestError("Montant invalide.", 422);
  const entryRef = optionalText(body.entryRef, 128, "Écriture liée");
  const documentId = body.documentId ?? null;
  if (documentId !== null && !isUuid(documentId)) throw new LedgerRequestError("Pièce liée invalide.", 422);
  return {
    kind: body.kind as ReviewNoteKind, body: requiredText(body.body, 4000, "Texte de la note"), amountCents: amountCents as number | null,
    entryRef, documentId: documentId as string | null, status: status as ReviewNoteStatus,
  };
}

export async function listReviewNotes(client: PoolClient, workspaceId: string, year: number): Promise<ReviewNote[]> {
  const result = await client.query<ReviewNote>(
    `SELECT n.id, n.tax_year AS "taxYear", n.kind, n.body, n.amount_cents::float8 AS "amountCents", n.status,
       CASE WHEN e.id IS NULL THEN NULL ELSE json_build_object('ref', e.external_reference, 'taxYear', e.tax_year, 'description', e.description) END AS entry,
       CASE WHEN d.id IS NULL THEN NULL ELSE json_build_object('id', d.id, 'originalFilename', d.original_filename) END AS document,
       creator.display_name AS "createdBy", n.created_at AS "createdAt", editor.display_name AS "updatedBy", n.updated_at AS "updatedAt"
     FROM app.accounting_review_note n
     LEFT JOIN app.financial_entry e ON e.workspace_id = n.workspace_id AND e.id = n.entry_id
     LEFT JOIN app.stored_document d ON d.workspace_id = n.workspace_id AND d.id = n.document_id
     LEFT JOIN app.user_account creator ON creator.id = n.created_by
     LEFT JOIN app.user_account editor ON editor.id = n.updated_by
     WHERE n.workspace_id = $1 AND n.tax_year = $2
     ORDER BY n.status = 'open' DESC, n.created_at DESC`, [workspaceId, year],
  );
  return result.rows;
}

async function resolveLinks(client: PoolClient, workspaceId: string, fields: NoteFields) {
  let entryId: string | null = null;
  if (fields.entryRef) {
    const entry = await client.query<{ id: string }>("SELECT id FROM app.financial_entry WHERE workspace_id = $1 AND external_reference = $2", [workspaceId, fields.entryRef]);
    entryId = entry.rows[0]?.id ?? null;
    if (!entryId) throw new LedgerRequestError("L’écriture liée est introuvable.", 422);
  }
  if (fields.documentId) {
    const document = await client.query("SELECT 1 FROM app.stored_document WHERE workspace_id = $1 AND id = $2", [workspaceId, fields.documentId]);
    if (!document.rowCount) throw new LedgerRequestError("La pièce liée est introuvable.", 422);
  }
  return entryId;
}

export async function createReviewNote(client: PoolClient, workspaceId: string, actorId: string, taxYear: number, fields: NoteFields) {
  const entryId = await resolveLinks(client, workspaceId, fields);
  const inserted = await client.query<{ id: string }>(
    `INSERT INTO app.accounting_review_note (workspace_id, tax_year, kind, body, amount_cents, entry_id, document_id, status, created_by, updated_by)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $9) RETURNING id`,
    [workspaceId, taxYear, fields.kind, fields.body, fields.amountCents, entryId, fields.documentId, fields.status, actorId],
  );
  const id = inserted.rows[0].id;
  await appendAuditEvent(client, workspaceId, actorId, "accounting_review_note_created", id,
    { taxYear, kind: fields.kind, status: fields.status, amountCents: fields.amountCents }, "accounting_review_note");
  return id;
}

export async function updateReviewNote(client: PoolClient, workspaceId: string, actorId: string, noteId: string, fields: NoteFields) {
  const entryId = await resolveLinks(client, workspaceId, fields);
  const updated = await client.query<{ previous_status: string; previous_kind: string }>(
    `UPDATE app.accounting_review_note n SET kind = $3, body = $4, amount_cents = $5, entry_id = $6, document_id = $7, status = $8,
       updated_by = $9, updated_at = now()
     FROM (SELECT id, status, kind FROM app.accounting_review_note WHERE workspace_id = $1 AND id = $2 FOR UPDATE) previous
     WHERE n.workspace_id = $1 AND n.id = previous.id
     RETURNING previous.status AS previous_status, previous.kind AS previous_kind`,
    [workspaceId, noteId, fields.kind, fields.body, fields.amountCents, entryId, fields.documentId, fields.status, actorId],
  );
  if (!updated.rows[0]) throw new LedgerRequestError("Note introuvable.", 404);
  await appendAuditEvent(client, workspaceId, actorId, "accounting_review_note_updated", noteId, {
    previousStatus: updated.rows[0].previous_status, status: fields.status, previousKind: updated.rows[0].previous_kind, kind: fields.kind,
    amountCents: fields.amountCents,
  }, "accounting_review_note");
}
