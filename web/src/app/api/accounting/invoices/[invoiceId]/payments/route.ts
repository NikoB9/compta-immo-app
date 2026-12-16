import { createHash, randomUUID } from "node:crypto";
import { AccessConfigurationError } from "@/server/auth/cloudflare-access";
import { RequestAuthorizationError, withAuthenticatedActor } from "@/server/auth/authenticated-actor";
import { readUtf8Body, RequestBodyError } from "@/server/http/request-body";
import { errorResponse as jsonErrorResponse, json as jsonResponse, readJsonObject } from "@/server/http/json-route";
import { cancelInvoicePayment, paymentEntryLabel } from "@/server/ledger/corrections";
import { appendAuditEvent, isUuid, LedgerRequestError, requireOwnedWorkspace } from "@/server/ledger/repository";

export const runtime = "nodejs";
const MAX_BODY_BYTES = 8 * 1024;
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
    return jsonResponse({ cancelled: true });
  } catch (error) { return jsonErrorResponse(error, "Le paiement n’a pas pu être annulé."); }
}

export async function POST(request: Request, { params }: RouteContext) {
  try {
    const { invoiceId } = await params;
    if (!isUuid(invoiceId)) throw new LedgerRequestError("Facture introuvable.", 404);
    const body = await readJson(request);
    if (!isUuid(body.workspaceId)) throw new LedgerRequestError("Espace de travail invalide.", 422);
    if (!isUuid(body.idempotencyKey)) throw new LedgerRequestError("Clé de reprise invalide.", 422);
    if (typeof body.paidOn !== "string" || !validDate(body.paidOn)) throw new LedgerRequestError("Date de paiement invalide.", 422);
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
    const requestHash = hashRequest({ invoiceId, paidOn, amountCents, paidBy, categoryCode: categoryCode ?? null });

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
      const entry = await client.query<{ id: string }>(
        `INSERT INTO app.financial_entry (
          workspace_id, building_id, unit_id, category_id, external_reference, category_code_snapshot,
          document_reference_snapshot, tax_year, occurred_on, entry_type, description, amount_cents,
          administrative_amount_cents, internal_only_cents, currency, review_status, created_by
        ) VALUES ($1, $2, $3, $4, $5, $6, $7, extract(year FROM $8::date)::smallint, $8,
          'expense', $9, $10, $10, 0, 'EUR', 'needs_review', $11) RETURNING id`,
        [workspaceId, invoice.building_id, invoice.unit_id, category?.id ?? null,
          `invoice-payment-${paymentId}`, category?.code ?? null, invoiceId, paidOn, label, amountCents, actorId],
      );
      await client.query(
        `INSERT INTO app.entry_document (workspace_id, entry_id, document_id) VALUES ($1, $2, $3)`,
        [workspaceId, entry.rows[0].id, invoice.invoice_document_id],
      );
      await client.query("UPDATE app.invoice_payment SET financial_entry_id = $1 WHERE workspace_id = $2 AND id = $3", [entry.rows[0].id, workspaceId, paymentId]);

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
        { invoiceId, amountCents, paidOn, paidBy, financialEntryId: entry.rows[0].id }, "invoice_payment");
      await appendAuditEvent(client, workspaceId, actorId, "ledger_entry_created", entry.rows[0].id,
        { source: "invoice_payment", invoiceId, paymentId }, "financial_entry");
      return { id: paymentId, financialEntryId: entry.rows[0].id, replayed: false };
    });
    return json(payment, 201);
  } catch (error) { return errorResponse(error); }
}

function validDate(value: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00.000Z`);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
}
function hashRequest(value: unknown) {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex");
}
async function readJson(request: Request) {
  const text = await readUtf8Body(request, MAX_BODY_BYTES);
  try {
    const parsed: unknown = JSON.parse(text);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error();
    return parsed as Record<string, unknown>;
  } catch { throw new LedgerRequestError("Corps JSON invalide.", 400); }
}
function json(value: unknown, status = 200) { return Response.json(value, { status, headers: { "Cache-Control": "private, no-store" } }); }
function errorResponse(error: unknown) {
  if (error instanceof RequestBodyError || error instanceof LedgerRequestError || error instanceof RequestAuthorizationError) return json({ error: error.message }, error.status);
  if (error instanceof AccessConfigurationError) return json({ error: "Authentication is not configured." }, 503);
  if ((error as { code?: string } | null)?.code === "23505") return json({ error: "Cette opération a déjà été enregistrée ou sa clé de reprise a déjà été utilisée." }, 409);
  if ((error as { code?: string } | null)?.code === "23514") return json({ error: "Le total des paiements dépasserait le montant de la facture." }, 409);
  if ((error as { code?: string } | null)?.code === "23503") return json({ error: "Une référence du paiement est invalide." }, 422);
  console.error("Invoice payment request failed.");
  return json({ error: "Le paiement n'a pas pu être enregistré." }, 503);
}
