import "server-only";

import type { PoolClient } from "pg";
import { ALLOCATION_CATEGORY_CODE, allocationProblem, MAX_ALLOCATIONS } from "../../../../packages/domain/src/allocations.js";
import { appendAuditEvent, LedgerRequestError } from "@/server/ledger/repository";

export type AllocationInput = { categoryCode: string; amountCents: number };

/** Reads the parts a request sends. An empty list removes the split. */
export function parseAllocations(value: unknown): AllocationInput[] {
  if (!Array.isArray(value) || value.length > MAX_ALLOCATIONS) throw new LedgerRequestError("Répartition invalide.", 422);
  return value.map((part) => {
    const { categoryCode, amountCents } = (part ?? {}) as Record<string, unknown>;
    if (typeof categoryCode !== "string" || !ALLOCATION_CATEGORY_CODE.test(categoryCode) || !Number.isSafeInteger(amountCents)) {
      throw new LedgerRequestError("Répartition invalide.", 422);
    }
    return { categoryCode, amountCents: amountCents as number };
  });
}

/**
 * Replaces how an entry is shared between categories, or removes the split with no parts. The entry keeps its amount,
 * its payment and its documents; it loses its single category and goes back to review, like any reclassification.
 */
export async function replaceEntryAllocations(client: PoolClient, workspaceId: string, actorId: string, entryId: string, parts: AllocationInput[]) {
  const found = await client.query<{ amount_cents: string; internal_only_cents: string; entry_type: string; archived_at: string | null }>(
    "SELECT amount_cents::text, internal_only_cents::text, entry_type, archived_at::text FROM app.financial_entry WHERE workspace_id = $1 AND id = $2 FOR UPDATE",
    [workspaceId, entryId],
  );
  const entry = found.rows[0];
  if (!entry || entry.archived_at) throw new LedgerRequestError("Écriture introuvable.", 404);
  if (parts.length) {
    if (Number(entry.internal_only_cents) > 0) throw new LedgerRequestError("Cette écriture a des frais internes. Retirez-les avant de la répartir.", 409);
    const problem = allocationProblem(Number(entry.amount_cents), parts);
    if (problem) throw new LedgerRequestError(problem, 422);
  }
  const categories = await client.query<{ id: string; code: string }>(
    "SELECT id, code FROM app.category WHERE workspace_id = $1 AND entry_type = $2 AND active AND code = ANY($3::text[])",
    [workspaceId, entry.entry_type, parts.map((part) => part.categoryCode)],
  );
  const ids = new Map(categories.rows.map((row) => [row.code, row.id]));
  if (parts.some((part) => !ids.has(part.categoryCode))) throw new LedgerRequestError("Choisissez des catégories actives du même type que l’écriture.", 422);

  await client.query("DELETE FROM app.financial_entry_allocation WHERE workspace_id = $1 AND entry_id = $2", [workspaceId, entryId]);
  await client.query(
    `INSERT INTO app.financial_entry_allocation (workspace_id, entry_id, entry_type, category_id, category_code_snapshot, amount_cents, position, created_by)
     SELECT $1, $2, $3, part.category_id, part.code, part.amount_cents, part.position, $4
     FROM unnest($5::uuid[], $6::text[], $7::bigint[]) WITH ORDINALITY AS part(category_id, code, amount_cents, position)`,
    [workspaceId, entryId, entry.entry_type, actorId, parts.map((part) => ids.get(part.categoryCode)), parts.map((part) => part.categoryCode), parts.map((part) => part.amountCents)],
  );
  await client.query(
    `UPDATE app.financial_entry SET category_id = NULL, category_code_snapshot = NULL, review_status = 'needs_review', updated_at = now()
     WHERE workspace_id = $1 AND id = $2`, [workspaceId, entryId],
  );
  await appendAuditEvent(client, workspaceId, actorId, parts.length ? "ledger_entry_allocated" : "ledger_entry_allocation_removed", entryId, {
    parts: parts.map((part) => `${part.categoryCode}:${part.amountCents}`).join(","),
  });
}

/** Whether the entry is split, for the routes that would change its amount or its single category. */
export async function isAllocated(client: PoolClient, workspaceId: string, entryId: string) {
  const found = await client.query("SELECT 1 FROM app.financial_entry_allocation WHERE workspace_id = $1 AND entry_id = $2 LIMIT 1", [workspaceId, entryId]);
  return Boolean(found.rowCount);
}
