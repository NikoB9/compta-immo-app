import "server-only";

import type { PoolClient } from "pg";
import { appendAuditEvent, LedgerRequestError } from "@/server/ledger/repository";

/** Text generated when a payment is recorded. `correctInvoice` finds these entries by this exact text, so changing it needs a data migration. */
export function paymentEntryLabel(supplierName: string, invoiceNumber: string | null) {
  return `Paiement facture ${supplierName}${invoiceNumber ? ` n° ${invoiceNumber}` : ""}`;
}

export function refundEntryLabel(supplierName: string, invoiceNumber: string | null) {
  return `Remboursement fournisseur ${supplierName}${invoiceNumber ? ` n° ${invoiceNumber}` : ""}`;
}

/** Removes a payment with everything it created: project movement, ledger entry and document links. */
export async function cancelInvoicePayment(client: PoolClient, workspaceId: string, actorId: string, invoiceId: string, paymentId: string) {
  await lockInvoice(client, workspaceId, invoiceId);
  const reimbursable = await reimbursableCents(client, workspaceId, invoiceId);
  const found = await client.query<{ amount_cents: string; paid_on: string; paid_by: string; financial_entry_id: string | null; project_id: string | null }>(
    `SELECT p.amount_cents::text, p.paid_on::text, p.paid_by, p.financial_entry_id, m.project_id
     FROM app.invoice_payment p
     LEFT JOIN app.project_movement m ON m.workspace_id = p.workspace_id AND m.invoice_payment_id = p.id
     WHERE p.workspace_id = $1 AND p.invoice_id = $2 AND p.id = $3 FOR UPDATE OF p`, [workspaceId, invoiceId, paymentId],
  );
  const payment = found.rows[0];
  if (!payment) throw new LedgerRequestError("Paiement introuvable pour cette facture.", 404);
  await requirePaidAboveRefunds(client, workspaceId, invoiceId, payment.amount_cents);
  await client.query("DELETE FROM app.project_movement WHERE workspace_id = $1 AND invoice_payment_id = $2", [workspaceId, paymentId]);
  await client.query("DELETE FROM app.invoice_payment WHERE workspace_id = $1 AND id = $2", [workspaceId, paymentId]);
  await requireLinkedReimbursementsCovered(client, workspaceId, invoiceId, reimbursable);
  await removeGeneratedEntry(client, workspaceId, payment.financial_entry_id);
  await appendAuditEvent(client, workspaceId, actorId, "invoice_payment_cancelled", paymentId, {
    invoiceId, projectId: payment.project_id, amountCents: payment.amount_cents, paidOn: payment.paid_on,
    paidBy: payment.paid_by, financialEntryId: payment.financial_entry_id,
  }, "invoice_payment");
}

/** Changes who paid, so the balance of the project follows. The amount and the ledger entry stay the same. */
export async function changePaymentPayer(client: PoolClient, workspaceId: string, actorId: string, invoiceId: string, paymentId: string, paidBy: "owner" | "mandatary" | "other") {
  await lockInvoice(client, workspaceId, invoiceId);
  const reimbursable = await reimbursableCents(client, workspaceId, invoiceId);
  const found = await client.query<{ paid_by: string }>(
    "SELECT paid_by FROM app.invoice_payment WHERE workspace_id = $1 AND invoice_id = $2 AND id = $3 FOR UPDATE", [workspaceId, invoiceId, paymentId],
  );
  if (!found.rows[0]) throw new LedgerRequestError("Paiement introuvable pour cette facture.", 404);
  if (found.rows[0].paid_by === paidBy) return;
  await client.query("UPDATE app.invoice_payment SET paid_by = $3 WHERE workspace_id = $1 AND id = $2", [workspaceId, paymentId, paidBy]);
  await requireLinkedReimbursementsCovered(client, workspaceId, invoiceId, reimbursable);
  await appendAuditEvent(client, workspaceId, actorId, "invoice_payment_payer_changed", paymentId, {
    invoiceId, previousPaidBy: found.rows[0].paid_by, paidBy,
  }, "invoice_payment");
}

export async function cancelProjectMovement(client: PoolClient, workspaceId: string, actorId: string, projectId: string, movementId: string) {
  // Read without a lock first: the invoice is always locked before its movements.
  const found = await client.query<{ movement_type: string; amount_cents: string; occurred_on: string; invoice_id: string | null; invoice_payment_id: string | null; financial_entry_id: string | null }>(
    `SELECT movement_type, amount_cents::text, occurred_on::text, invoice_id, invoice_payment_id, financial_entry_id
     FROM app.project_movement WHERE workspace_id = $1 AND project_id = $2 AND id = $3`, [workspaceId, projectId, movementId],
  );
  const movement = found.rows[0];
  if (!movement) throw new LedgerRequestError("Mouvement introuvable dans ce chantier.", 404);
  if (movement.invoice_payment_id && movement.invoice_id) {
    return cancelInvoicePayment(client, workspaceId, actorId, movement.invoice_id, movement.invoice_payment_id);
  }
  let reimbursable: Awaited<ReturnType<typeof reimbursableCents>> | null = null;
  if (movement.invoice_id) {
    await lockInvoice(client, workspaceId, movement.invoice_id);
    reimbursable = await reimbursableCents(client, workspaceId, movement.invoice_id);
    if (movement.movement_type === "supplier_payment") {
      await requirePaidAboveRefunds(client, workspaceId, movement.invoice_id, movement.amount_cents);
    }
  }
  const removed = await client.query(
    "DELETE FROM app.project_movement WHERE workspace_id = $1 AND project_id = $2 AND id = $3", [workspaceId, projectId, movementId],
  );
  if (!removed.rowCount) throw new LedgerRequestError("Ce mouvement a déjà été annulé.", 409);
  if (movement.invoice_id && reimbursable) await requireLinkedReimbursementsCovered(client, workspaceId, movement.invoice_id, reimbursable);
  await removeGeneratedEntry(client, workspaceId, movement.financial_entry_id);
  await appendAuditEvent(client, workspaceId, actorId, "project_movement_cancelled", movementId, {
    projectId, movementType: movement.movement_type, amountCents: movement.amount_cents, occurredOn: movement.occurred_on,
    invoiceId: movement.invoice_id, financialEntryId: movement.financial_entry_id,
  }, "project_movement");
}

export type InvoiceFields = { supplierName: string; invoiceNumber: string | null; invoiceDate: string | null; totalCents: number };

/** A person typed every field, so the correction also counts as the review of the invoice. */
export async function correctInvoice(client: PoolClient, workspaceId: string, actorId: string, invoiceId: string, fields: InvoiceFields) {
  const before = await lockInvoice(client, workspaceId, invoiceId);
  const { paid } = await invoiceBalance(client, workspaceId, invoiceId);
  if (BigInt(fields.totalCents) < paid) {
    throw new LedgerRequestError("Le total ne peut pas être inférieur aux paiements déjà enregistrés. Annulez d’abord le paiement erroné.", 409);
  }
  await client.query(
    `UPDATE app.supplier_invoice SET supplier_name = $3, invoice_number = $4, invoice_date = $5, invoice_total_cents = $6,
       extraction_status = 'confirmed' WHERE workspace_id = $1 AND id = $2`,
    [workspaceId, invoiceId, fields.supplierName, fields.invoiceNumber, fields.invoiceDate, fields.totalCents],
  );
  for (const [label, entries] of [
    [paymentEntryLabel, "SELECT financial_entry_id FROM app.invoice_payment WHERE workspace_id = $1 AND invoice_id = $2"],
    [refundEntryLabel, "SELECT financial_entry_id FROM app.project_movement WHERE workspace_id = $1 AND invoice_id = $2 AND movement_type = 'supplier_refund'"],
  ] as const) {
    await client.query(
      `UPDATE app.financial_entry SET description = $4, updated_at = now()
       WHERE workspace_id = $1 AND description = $3 AND id IN (${entries})`,
      [workspaceId, invoiceId, label(before.supplier_name, before.invoice_number), label(fields.supplierName, fields.invoiceNumber)],
    );
  }
  await appendAuditEvent(client, workspaceId, actorId, "supplier_invoice_corrected", invoiceId, {
    previousSupplierName: before.supplier_name, previousInvoiceNumber: before.invoice_number,
    previousInvoiceDate: before.invoice_date, previousTotalCents: before.invoice_total_cents, totalCents: fields.totalCents,
  }, "supplier_invoice");
}

/** Links an unassigned invoice and returns how many payments the project received. */
export async function linkInvoiceToProject(client: PoolClient, workspaceId: string, invoiceId: string, documentId: string, projectId: string) {
  const linked = await client.query<{ count: number }>(
    "SELECT app_private.link_accounting_document($1, $2, $3, $4, NULL) AS count", [workspaceId, documentId, projectId, invoiceId],
  );
  return linked.rows[0].count;
}

/** Moves an invoice and its movements to another project of the same property, or out of any project. */
export async function assignInvoiceProject(
  client: PoolClient, workspaceId: string, actorId: string, invoiceId: string, projectId: string | null, reimbursements: LinkedReimbursementChoice | null = null,
) {
  // Same locks in the same order as link_accounting_document: the document, then the invoice.
  await client.query("SELECT pg_advisory_xact_lock(hashtextextended(invoice_document_id::text, 0)) FROM app.supplier_invoice WHERE workspace_id = $1 AND id = $2", [workspaceId, invoiceId]);
  const invoice = await lockInvoice(client, workspaceId, invoiceId);
  const links = await client.query<{ project_id: string }>(
    "SELECT project_id FROM app.project_document WHERE workspace_id = $1 AND document_id = $2", [workspaceId, invoice.invoice_document_id],
  );
  const previous = links.rows.map((row) => row.project_id);
  if (projectId && previous.length === 1 && previous[0] === projectId) return;

  if (!projectId) {
    const blocking = await client.query(
      `SELECT 1 FROM app.project_movement WHERE workspace_id = $1 AND invoice_id = $2 AND invoice_payment_id IS NULL
         AND movement_type <> 'reimbursement' LIMIT 1`, [workspaceId, invoiceId],
    );
    if (blocking.rowCount) {
      throw new LedgerRequestError("Un remboursement fournisseur ou un ancien paiement de ce chantier est lié à cette facture. Annulez-le avant de détacher la facture.", 409);
    }
    await settleLinkedReimbursements(client, workspaceId, actorId, invoiceId, reimbursements, projectId);
    const proofs = await invoiceProofs(client, workspaceId, invoiceId);
    // The payments stay in the annual ledger. Only their project counterpart disappears.
    await client.query("DELETE FROM app.project_movement WHERE workspace_id = $1 AND invoice_id = $2", [workspaceId, invoiceId]);
    await unshareDocuments(client, workspaceId, [invoice.invoice_document_id, ...proofs], null);
  } else if (!previous.length) {
    await linkInvoiceToProject(client, workspaceId, invoiceId, invoice.invoice_document_id, projectId);
  } else {
    const target = await client.query(
      "SELECT 1 FROM app.construction_project WHERE workspace_id = $1 AND id = $2 AND status = 'active' AND building_id = $3",
      [workspaceId, projectId, invoice.building_id],
    );
    if (!target.rowCount) throw new LedgerRequestError("Choisissez un chantier actif du même bien que la facture.", 422);
    await settleLinkedReimbursements(client, workspaceId, actorId, invoiceId, reimbursements, projectId);
    const documents = [invoice.invoice_document_id, ...await invoiceProofs(client, workspaceId, invoiceId)];
    await client.query("UPDATE app.project_movement SET project_id = $3 WHERE workspace_id = $1 AND invoice_id = $2", [workspaceId, invoiceId, projectId]);
    await unshareDocuments(client, workspaceId, documents, projectId);
    await shareDocuments(client, workspaceId, actorId, documents, projectId);
  }
  await appendAuditEvent(client, workspaceId, actorId, "supplier_invoice_project_changed", invoiceId, {
    previousProjectId: previous[0] ?? null, projectId, linkedReimbursements: reimbursements,
  }, "supplier_invoice");
}

/** Mirrors the proof of a movement on its payment and its ledger entry. */
export async function syncPaymentProof(client: PoolClient, workspaceId: string, movementId: string, previousDocumentId: string | null, documentId: string | null) {
  const found = await client.query<{ invoice_payment_id: string | null; entry_id: string | null; invoice_document_id: string | null }>(
    `SELECT m.invoice_payment_id, COALESCE(p.financial_entry_id, m.financial_entry_id) AS entry_id, i.invoice_document_id
     FROM app.project_movement m
     LEFT JOIN app.invoice_payment p ON p.workspace_id = m.workspace_id AND p.id = m.invoice_payment_id
     LEFT JOIN app.supplier_invoice i ON i.workspace_id = m.workspace_id AND i.id = m.invoice_id
     WHERE m.workspace_id = $1 AND m.id = $2`, [workspaceId, movementId],
  );
  const link = found.rows[0];
  if (link?.invoice_payment_id) {
    await client.query("UPDATE app.invoice_payment SET proof_document_id = $3 WHERE workspace_id = $1 AND id = $2", [workspaceId, link.invoice_payment_id, documentId]);
  }
  if (!link?.entry_id) return;
  if (previousDocumentId && previousDocumentId !== link.invoice_document_id) {
    await client.query("DELETE FROM app.entry_document WHERE workspace_id = $1 AND entry_id = $2 AND document_id = $3", [workspaceId, link.entry_id, previousDocumentId]);
  }
  if (documentId) {
    await client.query("INSERT INTO app.entry_document (workspace_id, entry_id, document_id) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING", [workspaceId, link.entry_id, documentId]);
  }
}

async function invoiceProofs(client: PoolClient, workspaceId: string, invoiceId: string) {
  const found = await client.query<{ document_id: string }>(
    `SELECT evidence_document_id AS document_id FROM app.project_movement
     WHERE workspace_id = $1 AND invoice_id = $2 AND evidence_document_id IS NOT NULL
     UNION SELECT proof_document_id FROM app.invoice_payment
     WHERE workspace_id = $1 AND invoice_id = $2 AND proof_document_id IS NOT NULL`, [workspaceId, invoiceId],
  );
  return found.rows.map((row) => row.document_id);
}

async function shareDocuments(client: PoolClient, workspaceId: string, actorId: string, documentIds: string[], projectId: string) {
  await client.query(
    `INSERT INTO app.project_document (workspace_id, project_id, document_id, shared_by)
     SELECT $1, $2, document_id, $4 FROM unnest($3::uuid[]) AS document_id ON CONFLICT (project_id, document_id) DO NOTHING`,
    [workspaceId, projectId, documentIds, actorId],
  );
}

/** A proof still used by a movement that stays must remain readable in its project. */
async function unshareDocuments(client: PoolClient, workspaceId: string, documentIds: string[], exceptProjectId: string | null) {
  await client.query(
    `DELETE FROM app.project_document pd WHERE pd.workspace_id = $1 AND pd.document_id = ANY($2::uuid[]) AND pd.project_id IS DISTINCT FROM $3
       AND NOT EXISTS (SELECT 1 FROM app.project_movement m WHERE m.workspace_id = pd.workspace_id
         AND m.project_id = pd.project_id AND m.evidence_document_id = pd.document_id)`, [workspaceId, documentIds, exceptProjectId],
  );
}

async function lockInvoice(client: PoolClient, workspaceId: string, invoiceId: string) {
  const found = await client.query<{ supplier_name: string; invoice_number: string | null; invoice_date: string | null; invoice_total_cents: string; invoice_document_id: string; building_id: string | null }>(
    `SELECT supplier_name, invoice_number, invoice_date::text, invoice_total_cents::text, invoice_document_id, building_id
     FROM app.supplier_invoice WHERE workspace_id = $1 AND id = $2 AND deleted_at IS NULL FOR UPDATE`, [workspaceId, invoiceId],
  );
  if (!found.rows[0]) throw new LedgerRequestError("Facture introuvable.", 404);
  return found.rows[0];
}

/** Old project payments have no `invoice_payment` row, so they are counted from their movement. */
export async function invoiceBalance(client: PoolClient, workspaceId: string, invoiceId: string, exceptRefundId: string | null = null) {
  const result = await client.query<{ paid: string; refunded: string }>(
    `SELECT (COALESCE((SELECT sum(amount_cents) FROM app.invoice_payment WHERE workspace_id = $1 AND invoice_id = $2), 0)
       + COALESCE(sum(amount_cents) FILTER (WHERE movement_type = 'supplier_payment' AND invoice_payment_id IS NULL), 0))::text AS paid,
       COALESCE(sum(amount_cents) FILTER (WHERE movement_type = 'supplier_refund' AND id IS DISTINCT FROM $3), 0)::text AS refunded
     FROM app.project_movement WHERE workspace_id = $1 AND invoice_id = $2`, [workspaceId, invoiceId, exceptRefundId],
  );
  return { paid: BigInt(result.rows[0].paid), refunded: BigInt(result.rows[0].refunded) };
}

/**
 * What the mandatary paid for this invoice with his own money and was not given back yet: his payments, less the supplier
 * refunds he received and the reimbursements already linked to the invoice. Old payments without a payer count as his, as on screen.
 */
export async function reimbursableCents(client: PoolClient, workspaceId: string, invoiceId: string) {
  const result = await client.query<{ cents: string; linked: boolean }>(
    `SELECT (COALESCE((SELECT sum(amount_cents) FROM app.invoice_payment WHERE workspace_id = $1 AND invoice_id = $2 AND paid_by = 'mandatary'), 0)
       + COALESCE(sum(amount_cents) FILTER (WHERE movement_type = 'supplier_payment' AND invoice_payment_id IS NULL), 0)
       - COALESCE(sum(amount_cents) FILTER (WHERE movement_type = 'supplier_refund' AND COALESCE(received_by, 'mandatary') = 'mandatary'), 0)
       - COALESCE(sum(amount_cents) FILTER (WHERE movement_type = 'reimbursement'), 0))::text AS cents,
       bool_or(movement_type = 'reimbursement') IS TRUE AS linked
     FROM app.project_movement WHERE workspace_id = $1 AND invoice_id = $2`, [workspaceId, invoiceId],
  );
  return { cents: BigInt(result.rows[0].cents), linked: result.rows[0].linked };
}

/**
 * What happens to the reimbursements to the mandatary linked to an invoice that changes project. They stay in the old project
 * without their invoice, are deleted, or follow the invoice. The person chooses: each answer is right in some case.
 */
export const LINKED_REIMBURSEMENT_CHOICES = ["unlink", "delete", "move"] as const;
export type LinkedReimbursementChoice = typeof LINKED_REIMBURSEMENT_CHOICES[number];

async function settleLinkedReimbursements(
  client: PoolClient, workspaceId: string, actorId: string, invoiceId: string, choice: LinkedReimbursementChoice | null, targetProjectId: string | null,
) {
  const linked = await client.query<{ id: string; project_id: string; amount_cents: string; occurred_on: string }>(
    `SELECT id, project_id, amount_cents::text, occurred_on::text FROM app.project_movement
     WHERE workspace_id = $1 AND invoice_id = $2 AND movement_type = 'reimbursement' ORDER BY id FOR UPDATE`, [workspaceId, invoiceId],
  );
  if (!linked.rows.length) return;
  if (!choice) {
    const totalCents = linked.rows.reduce((total, row) => total + Number(row.amount_cents), 0);
    throw new LedgerRequestError("Des remboursements au mandataire sont liés à cette facture. Choisissez ce qu’ils deviennent.", 409,
      { linkedReimbursements: { count: linked.rows.length, totalCents } });
  }
  if (choice === "move") {
    if (!targetProjectId) throw new LedgerRequestError("Une facture détachée n’a pas de chantier où déplacer ses remboursements.", 422);
    // They follow the invoice with its other movements.
    return;
  }
  const ids = linked.rows.map((row) => row.id);
  if (choice === "delete") {
    await client.query("DELETE FROM app.project_movement WHERE workspace_id = $1 AND id = ANY($2::uuid[])", [workspaceId, ids]);
  } else {
    await client.query("UPDATE app.project_movement SET invoice_id = NULL WHERE workspace_id = $1 AND id = ANY($2::uuid[])", [workspaceId, ids]);
  }
  for (const movement of linked.rows) {
    await appendAuditEvent(client, workspaceId, actorId, choice === "delete" ? "project_movement_deleted_with_invoice_move" : "project_movement_invoice_unlinked", movement.id, {
      projectId: movement.project_id, invoiceId, amountCents: movement.amount_cents, occurredOn: movement.occurred_on,
    }, "project_movement");
  }
}

/**
 * Runs after the change, inside its transaction, with the figure read before it: a change may not take the mandatary below
 * the reimbursements linked to the invoice. Only a drop caused by this change counts. A supplier refund he received after
 * being reimbursed legitimately leaves him owing money, and that must not block unrelated corrections.
 */
async function requireLinkedReimbursementsCovered(client: PoolClient, workspaceId: string, invoiceId: string, before: { cents: bigint }) {
  const { cents, linked } = await reimbursableCents(client, workspaceId, invoiceId);
  if (linked && cents < BigInt(0) && cents < before.cents) {
    throw new LedgerRequestError("Un remboursement au mandataire est lié à ce paiement. Annulez ce remboursement d’abord, puis recommencez.", 409);
  }
}

async function requirePaidAboveRefunds(client: PoolClient, workspaceId: string, invoiceId: string, removedCents: string) {
  const { paid, refunded } = await invoiceBalance(client, workspaceId, invoiceId);
  if (paid - BigInt(removedCents) < refunded) {
    throw new LedgerRequestError("Un remboursement de cette facture dépend de ce paiement. Annulez d’abord le remboursement.", 409);
  }
}

async function removeGeneratedEntry(client: PoolClient, workspaceId: string, entryId: string | null) {
  if (!entryId) return;
  const entry = await client.query<{ review_status: string }>(
    "SELECT review_status FROM app.financial_entry WHERE workspace_id = $1 AND id = $2 FOR UPDATE", [workspaceId, entryId],
  );
  if (entry.rows[0]?.review_status === "confirmed") {
    throw new LedgerRequestError("L’écriture comptable liée est confirmée. Repassez-la « À vérifier » dans la comptabilité avant d’annuler.", 409);
  }
  await client.query("DELETE FROM app.entry_document WHERE workspace_id = $1 AND entry_id = $2", [workspaceId, entryId]);
  await client.query("DELETE FROM app.financial_entry WHERE workspace_id = $1 AND id = $2", [workspaceId, entryId]);
}
