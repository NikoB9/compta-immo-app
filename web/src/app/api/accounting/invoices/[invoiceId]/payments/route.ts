import { createHash, randomUUID } from "node:crypto";
import { withAuthenticatedActor } from "@/server/auth/authenticated-actor";
import { errorResponse, isIsoDate, json, readJsonObject } from "@/server/http/json-route";
import { allocationProblem } from "../../../../../../../../packages/domain/src/allocations.js";
import { parseAllocations, replaceEntryAllocations } from "@/server/ledger/allocations";
import { cancelInvoicePayment, changePaymentPayer, insertInvoiceLedgerEntry, paymentEntryLabel } from "@/server/ledger/corrections";
import { refuseMatchingExpense } from "@/server/ledger/duplicates";
import { appendAuditEvent, isUuid, LedgerRequestError, requireOwnedWorkspace } from "@/server/ledger/repository";

export const runtime = "nodejs";
type RouteContext = { params: Promise<{ invoiceId: string }> };

export async function DELETE(request: Request, { params }: RouteContext) {
  try {
    const { invoiceId } = await params;
    const body = await readJsonObject(request);
    const paymentId = body.paymentId;
    if (!isUuid(invoiceId) || !isUuid(paymentId)) throw new LedgerRequestError("Paiement introuvable.", 404);
    await withAuthenticatedActor(request, async (client, _identity, actorId) => {
      const workspaceId = await requireOwnedWorkspace(client, body.workspaceId);
      await cancelInvoicePayment(client, workspaceId, actorId, invoiceId, paymentId);
    });
    return json({ cancelled: true });
  } catch (error) { return errorResponse(error, "Le paiement n’a pas pu être annulé."); }
}

export async function PATCH(request: Request, { params }: RouteContext) {
  try {
    const { invoiceId } = await params;
    const body = await readJsonObject(request);
    const { paymentId, paidBy } = body;
    if (!isUuid(invoiceId) || !isUuid(paymentId)) throw new LedgerRequestError("Paiement introuvable.", 404);
    if (paidBy !== "owner" && paidBy !== "mandatary" && paidBy !== "other") throw new LedgerRequestError("Choisissez qui a payé la facture.", 422);
    await withAuthenticatedActor(request, async (client, _identity, actorId) => {
      const workspaceId = await requireOwnedWorkspace(client, body.workspaceId);
      await changePaymentPayer(client, workspaceId, actorId, invoiceId, paymentId, paidBy);
    });
    return json({ paidBy });
  } catch (error) { return errorResponse(error, "Le payeur n’a pas pu être modifié."); }
}

export async function POST(request: Request, { params }: RouteContext) {
  try {
    const { invoiceId } = await params;
    if (!isUuid(invoiceId)) throw new LedgerRequestError("Facture introuvable.", 404);
    const body = await readJsonObject(request);
    if (!isUuid(body.workspaceId)) throw new LedgerRequestError("Espace de travail invalide.", 422);
    if (!isUuid(body.idempotencyKey)) throw new LedgerRequestError("Clé de reprise invalide.", 422);
    if (!isIsoDate(body.paidOn)) throw new LedgerRequestError("Date de paiement invalide.", 422);
    if (!Number.isSafeInteger(body.amountCents) || Number(body.amountCents) <= 0) throw new LedgerRequestError("Montant payé invalide.", 422);
    if (body.paidBy !== "owner" && body.paidBy !== "mandatary" && body.paidBy !== "other") throw new LedgerRequestError("Choisissez qui a payé la facture.", 422);
    if (body.categoryCode != null && (typeof body.categoryCode !== "string" || !/^[A-Za-z0-9_-]{1,80}$/.test(body.categoryCode))) {
      throw new LedgerRequestError("Catégorie comptable invalide.", 422);
    }
    const paidOn = body.paidOn;
    const amountCents = body.amountCents as number;
    const paidBy = body.paidBy;
    const categoryCode = body.categoryCode as string | null | undefined;
    const idempotencyKey = body.idempotencyKey;
    // Optional: the payment shared between several categories at once. The same parts can be changed later from the entry.
    const allocations = body.allocations === undefined ? [] : parseAllocations(body.allocations);
    if (allocations.length) {
      if (categoryCode) throw new LedgerRequestError("Choisissez une catégorie ou une répartition, pas les deux.", 422);
      const problem = allocationProblem(amountCents, allocations);
      if (problem) throw new LedgerRequestError(problem, 422);
    }
    const requestHash = hashRequest({ invoiceId, paidOn, amountCents, paidBy, categoryCode: categoryCode ?? null, ...allocations.length ? { allocations } : {} });

    const payment = await withAuthenticatedActor(request, async (client, _identity, actorId) => {
      const workspaceId = await requireOwnedWorkspace(client, body.workspaceId);
      const invoiceResult = await client.query<{
        id: string; building_id: string | null; unit_id: string | null; supplier_name: string;
        invoice_number: string | null; invoice_document_id: string; invoice_total_cents: string;
      }>(
        `SELECT id, building_id, unit_id, supplier_name, invoice_number, invoice_document_id, invoice_total_cents::text
         FROM app.supplier_invoice WHERE workspace_id = $1 AND id = $2 AND deleted_at IS NULL FOR UPDATE`, [workspaceId, invoiceId],
      );
      const invoice = invoiceResult.rows[0];
      if (!invoice) throw new LedgerRequestError("Facture introuvable.", 404);
      if (!invoice.building_id) throw new LedgerRequestError("Cette ancienne facture doit d'abord être rattachée à un bien.", 409);

      const previousPayment = await client.query<{
        id: string; created_by: string | null; idempotency_request_hash: string; financial_entry_id: string | null;
      }>(
        `SELECT id, created_by, idempotency_request_hash, financial_entry_id
         FROM app.invoice_payment WHERE workspace_id = $1 AND idempotency_key = $2`,
        [workspaceId, idempotencyKey],
      );
      if (previousPayment.rows[0]) {
        const previous = previousPayment.rows[0];
        if (previous.created_by !== actorId || previous.idempotency_request_hash?.trim() !== requestHash) {
          throw new LedgerRequestError("Cette clé de reprise a déjà servi à une autre opération.", 409);
        }
        if (!previous.financial_entry_id) throw new LedgerRequestError("Le paiement existe sans écriture comptable associée; une réconciliation est requise.", 409);
        return { id: previous.id, financialEntryId: previous.financial_entry_id, replayed: true };
      }

      let category: { id: string; code: string } | null = null;
      if (categoryCode) {
        const found = await client.query<{ id: string; code: string }>(
          `SELECT id, code FROM app.category WHERE workspace_id = $1 AND code = $2 AND entry_type = 'expense' AND active`,
          [workspaceId, categoryCode],
        );
        category = found.rows[0] ?? null;
        if (!category) throw new LedgerRequestError("Catégorie de dépense inconnue.", 422);
      }

      if (body.confirmDuplicate !== true) await refuseMatchingExpense(client, workspaceId, invoice.building_id, { paidOn, amountCents });

      const paymentId = randomUUID();
      const insertedPayment = await client.query<{ id: string }>(
        `INSERT INTO app.invoice_payment (
          id, workspace_id, invoice_id, paid_on, amount_cents, paid_by, created_by,
          idempotency_key, idempotency_request_hash
        ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
        ON CONFLICT (workspace_id, idempotency_key) WHERE idempotency_key IS NOT NULL DO NOTHING
        RETURNING id`,
        [paymentId, workspaceId, invoiceId, paidOn, amountCents, paidBy, actorId, idempotencyKey, requestHash],
      );
      if (!insertedPayment.rows[0]) {
        const existing = await client.query<{
          id: string; created_by: string | null; idempotency_request_hash: string; financial_entry_id: string | null;
        }>(
          `SELECT id, created_by, idempotency_request_hash, financial_entry_id
           FROM app.invoice_payment WHERE workspace_id = $1 AND idempotency_key = $2`,
          [workspaceId, idempotencyKey],
        );
        const previous = existing.rows[0];
        if (!previous || previous.created_by !== actorId || previous.idempotency_request_hash?.trim() !== requestHash) {
          throw new LedgerRequestError("Cette clé de reprise a déjà servi à une autre opération.", 409);
        }
        if (!previous.financial_entry_id) throw new LedgerRequestError("Le paiement existe sans écriture comptable associée; une réconciliation est requise.", 409);
        return { id: previous.id, financialEntryId: previous.financial_entry_id, replayed: true };
      }
      const label = paymentEntryLabel(invoice.supplier_name, invoice.invoice_number);
      const entryId = await insertInvoiceLedgerEntry(client, {
        workspaceId, actorId, invoiceId, buildingId: invoice.building_id, unitId: invoice.unit_id, category,
        entryType: "expense", externalReference: `invoice-payment-${paymentId}`, description: label,
        occurredOn: paidOn, amountCents, documentIds: [invoice.invoice_document_id],
      });
      await client.query("UPDATE app.invoice_payment SET financial_entry_id = $1 WHERE workspace_id = $2 AND id = $3", [entryId, workspaceId, paymentId]);
      if (allocations.length) await replaceEntryAllocations(client, workspaceId, actorId, entryId, allocations);

      const project = await client.query<{ project_id: string }>(
        `SELECT pd.project_id FROM app.project_document pd
         JOIN app.supplier_invoice i ON i.workspace_id = pd.workspace_id AND i.invoice_document_id = pd.document_id
         WHERE pd.workspace_id = $1 AND i.id = $2 ORDER BY pd.created_at LIMIT 1`, [workspaceId, invoiceId],
      );
      if (project.rows[0]) {
        await client.query(
          `INSERT INTO app.project_movement (
            workspace_id, project_id, movement_type, occurred_on, amount_cents, invoice_id,
            invoice_payment_id, evidence_document_id, paid_in_cash, note, created_by,
            idempotency_key, idempotency_request_hash
          ) VALUES ($1, $2, 'supplier_payment', $3, $4, $5, $6, NULL, false, 'Paiement saisi depuis la comptabilité', $7, $8, $9)`,
          [workspaceId, project.rows[0].project_id, paidOn, amountCents, invoiceId, paymentId, actorId,
            idempotencyKey, hashRequest({ source: "accounting", invoiceId, paidOn, amountCents })],
        );
      }
      await appendAuditEvent(client, workspaceId, actorId, "invoice_payment_created", paymentId,
        { invoiceId, amountCents, paidOn, paidBy, financialEntryId: entryId }, "invoice_payment");
      await appendAuditEvent(client, workspaceId, actorId, "ledger_entry_created", entryId,
        { source: "invoice_payment", invoiceId, paymentId }, "financial_entry");
      return { id: paymentId, financialEntryId: entryId, replayed: false };
    });
    return json(payment, 201);
  } catch (error) {
    return errorResponse(error, "Le paiement n’a pas pu être enregistré.", {
      "23505": ["Cette opération a déjà été enregistrée ou sa clé de reprise a déjà été utilisée.", 409],
      "23514": ["Le total des paiements dépasserait le montant de la facture.", 409],
      "23503": ["Une référence du paiement est invalide.", 422],
    });
  }
}

function hashRequest(value: unknown) {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex");
}
