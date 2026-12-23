import { createHash } from "node:crypto";
import type { PoolClient } from "pg";
import { AccessConfigurationError } from "@/server/auth/cloudflare-access";
import { RequestAuthorizationError, withAuthenticatedActor } from "@/server/auth/authenticated-actor";
import { reconcileDebours } from "../../../../../../../packages/domain/src/reconcile-debours.js";
import { parseEuroToCents } from "../../../../../../../packages/domain/src/money.js";
import { logFailure } from "@/server/http/log-failure";
import { readUtf8Body, RequestBodyError } from "@/server/http/request-body";
import { cancelProjectMovement, paymentEntryLabel, refundEntryLabel, syncPaymentProof, invoiceBalance, reimbursableCents, insertInvoiceLedgerEntry } from "@/server/ledger/corrections";
import { refuseMatchingExpense } from "@/server/ledger/duplicates";
import { appendAuditEvent, isUuid, LedgerRequestError, requireActiveProject, requireOwnedWorkspace } from "@/server/ledger/repository";

export const runtime = "nodejs";
const MAX_BODY_BYTES = 16 * 1024;
const MOVEMENT_TYPES = ["advance", "supplier_payment", "reimbursement", "supplier_refund", "return"] as const;
type MovementType = typeof MOVEMENT_TYPES[number];

type RouteContext = { params: Promise<{ projectId: string }> };

export async function GET(request: Request, { params }: RouteContext) {
  try {
    const { projectId } = await params;
    if (!isUuid(projectId)) throw new LedgerRequestError("Chantier introuvable.", 404);
    const searchFilters = parseInvoiceSearch(new URL(request.url).searchParams);
    const data = await withAuthenticatedActor(request, async (client) => {
      const project = await client.query<{ id: string; workspace_id: string; name: string; status: string; can_edit: boolean }>(
        `SELECT p.id, p.workspace_id, p.name, p.status,
                app_private.owns_workspace(p.workspace_id) AS can_edit
         FROM app.construction_project p WHERE p.id = $1`,
        [projectId],
      );
      const projectRow = project.rows[0];
      if (!projectRow) throw new LedgerRequestError("Chantier introuvable.", 404);

      const movements = await client.query<{
        id: string;
        movement_type: MovementType;
        occurred_on: string;
        amount_cents: string;
        invoice_id: string | null;
        evidence_document_id: string | null;
        paid_in_cash: boolean;
        note: string | null;
        supplier_name: string | null;
        invoice_number: string | null;
        invoice_total_cents: string | null;
        invoice_document_id: string | null;
        financial_entry_id: string | null;
        received_by: "owner" | "mandatary" | "other" | null;
        paid_by: "owner" | "mandatary" | "other" | null;
        invoice_payment_id: string | null;
        invoice_receipted: boolean | null;
      }>(
        `SELECT m.id, m.movement_type, m.occurred_on::text, m.amount_cents::text,
                m.invoice_id, m.evidence_document_id, m.paid_in_cash, m.note,
                i.supplier_name, i.invoice_number, i.invoice_total_cents::text, i.invoice_document_id, i.receipted AS invoice_receipted,
                m.received_by, COALESCE(m.financial_entry_id, ip.financial_entry_id) AS financial_entry_id, ip.paid_by, m.invoice_payment_id
         FROM app.project_movement m
         LEFT JOIN app.supplier_invoice i ON i.workspace_id = m.workspace_id AND i.id = m.invoice_id
         LEFT JOIN app.invoice_payment ip ON ip.workspace_id = m.workspace_id AND ip.id = m.invoice_payment_id
         WHERE m.workspace_id = $1 AND m.project_id = $2
         ORDER BY m.occurred_on DESC, m.created_at DESC, m.id`,
        [projectRow.workspace_id, projectId],
      );
      const projectInvoices = await client.query<{
        id: string;
        supplier_name: string;
        invoice_number: string | null;
        invoice_date: string | null;
        invoice_total_cents: string;
        invoice_document_id: string;
        extraction_status: "needs_review" | "confirmed";
        receipted: boolean;
        line_items: Array<{
          id: string;
          lineNumber: number;
          description: string;
          quantity: string | null;
          unit: string | null;
          unitPriceCents: string | null;
          amountBasis: "before_tax" | "after_tax" | "unknown";
          taxRateBasisPoints: number | null;
          taxAmountCents: string | null;
          lineTotalCents: string | null;
          sourcePage: number | null;
          confidence: string | null;
          source: "native_pdf_text" | "local_ocr" | "litellm" | null;
          reviewStatus: "needs_review" | "confirmed" | "excluded";
        }>;
      }>(
        `SELECT i.id, i.supplier_name, i.invoice_number, i.invoice_date::text,
                i.invoice_total_cents::text, i.invoice_document_id, i.extraction_status, i.receipted,
                COALESCE((
                  SELECT json_agg(json_build_object(
                    'id', li.id, 'lineNumber', li.line_number, 'description', li.description,
                    'quantity', trim_scale(li.quantity)::text, 'unit', li.unit,
                    'unitPriceCents', li.unit_price_cents::text, 'amountBasis', li.amount_basis,
                    'taxRateBasisPoints', li.tax_rate_basis_points,
                    'taxAmountCents', li.tax_amount_cents::text, 'lineTotalCents', li.line_total_cents::text,
                    'sourcePage', li.source_page, 'confidence', li.confidence::text,
                    'source', li.extracted_fields->>'source',
                    'reviewStatus', li.review_status
                  ) ORDER BY li.line_number)
                  FROM app.invoice_line_item li
                  WHERE li.workspace_id = i.workspace_id AND li.invoice_id = i.id
                ), '[]'::json) AS line_items
         FROM app.supplier_invoice i
         JOIN app.project_document d ON d.workspace_id = i.workspace_id AND d.document_id = i.invoice_document_id
         WHERE d.project_id = $1 AND i.workspace_id = $2 AND i.deleted_at IS NULL
           AND (
             $3::text = ''
             OR numnode(plainto_tsquery('french', $3)) = 0
             OR to_tsvector('french', coalesce(i.supplier_name, '') || ' ' || coalesce(i.invoice_number, ''))
                @@ plainto_tsquery('french', $3)
             OR EXISTS (
               SELECT 1 FROM app.invoice_line_item search_line
               WHERE search_line.workspace_id = i.workspace_id AND search_line.invoice_id = i.id
                 AND to_tsvector('french', search_line.description) @@ plainto_tsquery('french', $3)
             )
           )
           AND (
             ($4::bigint IS NULL AND $5::bigint IS NULL)
             OR (i.invoice_total_cents >= COALESCE($4::bigint, 0)
                 AND i.invoice_total_cents <= COALESCE($5::bigint, 9223372036854775807))
             OR EXISTS (
               SELECT 1 FROM app.invoice_line_item amount_line
               WHERE amount_line.workspace_id = i.workspace_id AND amount_line.invoice_id = i.id
                 AND amount_line.line_total_cents IS NOT NULL
                 AND amount_line.line_total_cents >= COALESCE($4::bigint, 0)
                 AND amount_line.line_total_cents <= COALESCE($5::bigint, 9223372036854775807)
             )
           )
         ORDER BY i.invoice_date DESC NULLS LAST, i.created_at DESC, i.id`,
        [projectId, projectRow.workspace_id, searchFilters.query, searchFilters.minCents, searchFilters.maxCents],
      );
      const allProjectInvoices = await client.query<{ id: string; supplier_name: string; invoice_number: string | null; invoice_date: string | null; invoice_total_cents: string; invoice_document_id: string; receipted: boolean }>(
        `SELECT i.id, i.supplier_name, i.invoice_number, i.invoice_date::text,
                i.invoice_total_cents::text, i.invoice_document_id, i.receipted
         FROM app.supplier_invoice i
         JOIN app.project_document d ON d.workspace_id = i.workspace_id AND d.document_id = i.invoice_document_id
         WHERE d.project_id = $1 AND i.workspace_id = $2 AND i.deleted_at IS NULL`,
        [projectId, projectRow.workspace_id],
      );
      const invoiceMap = new Map<string, { id: string; totalCents: number }>(allProjectInvoices.rows.map((invoice) => [
        invoice.id, { id: invoice.id, totalCents: safeCents(invoice.invoice_total_cents) },
      ]));
      const invoices = projectInvoices.rows.map((invoice) => {
        return {
          id: invoice.id,
          supplierName: invoice.supplier_name,
          invoiceNumber: invoice.invoice_number,
          invoiceDate: invoice.invoice_date,
          totalCents: safeCents(invoice.invoice_total_cents),
          documentId: invoice.invoice_document_id,
          extractionStatus: invoice.extraction_status,
          receipted: invoice.receipted,
          lineItems: invoice.line_items.map((line) => ({
            ...line,
            unitPriceCents: line.unitPriceCents === null ? null : safeCents(line.unitPriceCents),
            taxAmountCents: line.taxAmountCents === null ? null : safeCents(line.taxAmountCents),
            lineTotalCents: line.lineTotalCents === null ? null : safeCents(line.lineTotalCents),
          })),
        };
      });
      const rows = movements.rows.map((movement) => {
        if (movement.invoice_id && movement.invoice_total_cents) {
          invoiceMap.set(movement.invoice_id, { id: movement.invoice_id, totalCents: safeCents(movement.invoice_total_cents) });
        }
        return {
          id: movement.id,
          movementType: movement.movement_type,
          occurredOn: movement.occurred_on,
          amountCents: safeCents(movement.amount_cents),
          invoiceId: movement.invoice_id,
          evidenceDocumentId: movement.evidence_document_id,
          paidInCash: movement.paid_in_cash,
          note: movement.note,
          supplierName: movement.supplier_name,
          invoiceNumber: movement.invoice_number,
          invoiceTotalCents: movement.invoice_total_cents ? safeCents(movement.invoice_total_cents) : null,
          invoiceDocumentId: movement.invoice_document_id,
          invoiceReceipted: movement.invoice_receipted === true,
          financialEntryId: movement.financial_entry_id,
          receivedBy: movement.received_by,
          paidBy: movement.paid_by ?? "mandatary",
          paymentId: movement.invoice_payment_id,
        };
      });
      const summary = reconcileDebours({
        advances: amounts(rows, "advance"),
        reimbursements: amounts(rows, "reimbursement"),
        supplierRefunds: rows.filter((row) => row.movementType === "supplier_refund")
          .map(({ amountCents, receivedBy, invoiceId }) => ({ amountCents, receivedBy: receivedBy ?? "mandatary", invoiceId })),
        returns: amounts(rows, "return"),
        invoices: [...invoiceMap.values()],
        supplierPayments: rows.filter((row) => row.movementType === "supplier_payment")
          .map((row) => ({ amountCents: row.amountCents, invoiceId: row.invoiceId, paidBy: row.paidBy })),
      });
      // Invoices, proofs and mandates are listed with their records. A guest does not see who shared a file,
      // nor the documents taken off the project.
      const files = await client.query<{ id: string; filename: string; addedAt: string; sharedBy: string | null; accounting: boolean; removedAt: string | null }>(
        `SELECT d.id, d.original_filename AS "filename", pd.created_at AS "addedAt",
                COALESCE(up.display_name, u.display_name) AS "sharedBy", pd.accounting_attachment AS "accounting", pd.removed_at AS "removedAt"
         FROM app.project_document pd JOIN app.stored_document d
           ON d.workspace_id = pd.workspace_id AND d.id = pd.document_id
         LEFT JOIN app.user_account u ON u.id = pd.shared_by
         LEFT JOIN app.user_profile up ON up.user_id = pd.shared_by
         WHERE pd.workspace_id = $1 AND pd.project_id = $2 AND (pd.accounting_attachment OR pd.shared_as_document)
         ORDER BY pd.created_at DESC, d.id`, [projectRow.workspace_id, projectId],
      );
      const attachments = files.rows.filter((file) => file.accounting).map(({ id, filename }) => ({ id, filename }));
      const shared = files.rows.filter((file) => !file.accounting).map(({ id, filename, addedAt, sharedBy, removedAt }) => ({ id, filename, addedAt, sharedBy, removedAt }));
      const documents = shared.filter((file) => !file.removedAt);
      const removedDocuments = shared.filter((file) => file.removedAt);
      const allInvoices = allProjectInvoices.rows.map((invoice) => ({
        id: invoice.id,
        supplierName: invoice.supplier_name,
        invoiceNumber: invoice.invoice_number,
        invoiceDate: invoice.invoice_date,
        totalCents: safeCents(invoice.invoice_total_cents),
        documentId: invoice.invoice_document_id,
        receipted: invoice.receipted,
      }));
      return { project: projectRow, attachments, documents, removedDocuments, invoices, allInvoices, invoiceCount: allInvoices.length, movements: rows, summary };
    });
    return json(data);
  } catch (error) {
    return errorResponse(error);
  }
}

function parseInvoiceSearch(params: URLSearchParams) {
  const query = params.get("q")?.trim() ?? "";
  if (query.length > 120 || query.includes("\0")) throw new LedgerRequestError("Recherche trop longue.", 422);
  const minCents = parseOptionalSearchAmount(params.get("min"), "Montant minimum");
  const maxCents = parseOptionalSearchAmount(params.get("max"), "Montant maximum");
  if (minCents !== null && maxCents !== null && minCents > maxCents) {
    throw new LedgerRequestError("Le montant minimum doit être inférieur ou égal au montant maximum.", 422);
  }
  return { query, minCents, maxCents };
}

function parseOptionalSearchAmount(value: string | null, label: string) {
  if (value === null || value.trim() === "") return null;
  if (value.length > 32) throw new LedgerRequestError(`${label} invalide.`, 422);
  try {
    const cents = parseEuroToCents(value);
    if (cents < 0) throw new Error();
    return cents;
  } catch {
    throw new LedgerRequestError(`${label} invalide.`, 422);
  }
}

export async function POST(request: Request, { params }: RouteContext) {
  try {
    const { projectId } = await params;
    if (!isUuid(projectId)) throw new LedgerRequestError("Chantier introuvable.", 404);
    const body = await readJson(request);
    const movement = parseMovement(body);
    if (!isUuid(body.idempotencyKey)) throw new LedgerRequestError("Clé de reprise invalide.", 422);
    const idempotencyKey = body.idempotencyKey;
    const requestHash = hashRequest({ projectId, ...movement });
    const result = await withAuthenticatedActor(request, async (client, _identity, actorId) => {
      const { workspaceId } = await requireActiveProject(client, projectId);

      const existingMovement = await findIdempotentMovement(client, workspaceId, idempotencyKey);
      if (existingMovement) return replayMovement(existingMovement, actorId, requestHash);

      const invoices = await lockInvoices(client, workspaceId, projectId, movement.allocations.map(({ invoiceId }) => invoiceId));
      if (invoices.size) {
        const afterLock = await findIdempotentMovement(client, workspaceId, idempotencyKey);
        if (afterLock) return replayMovement(afterLock, actorId, requestHash);
      }
      for (const allocation of movement.allocations) {
        await checkAllocation(client, workspaceId, projectId, movement, allocation, invoices.get(allocation.invoiceId)!, body.confirmDuplicate === true);
      }
      if (movement.evidenceDocumentId) {
        const document = await client.query(
          `SELECT id FROM app.stored_document WHERE workspace_id = $1 AND id = $2`,
          [workspaceId, movement.evidenceDocumentId],
        );
        if (!document.rows[0]) throw new LedgerRequestError("Justificatif introuvable dans cet espace.", 404);
      }
      // One movement per invoice, so each one keeps its own payment, ledger entry and cancellation.
      const rows: Array<{ invoiceId: string | null; amountCents: number }> = movement.allocations.length ? movement.allocations : [{ invoiceId: null, amountCents: movement.amountCents }];
      const ids: string[] = [];
      for (const [index, row] of rows.entries()) {
        const id = await insertMovement(client, { workspaceId, projectId, actorId, requestHash, key: rowKey(idempotencyKey, index) },
          movement, row.amountCents, row.invoiceId ? invoices.get(row.invoiceId)! : null);
        if (id === null) {
          const previous = index === 0 && movement.type !== "supplier_payment" ? await findIdempotentMovement(client, workspaceId, idempotencyKey) : null;
          if (previous) return replayMovement(previous, actorId, requestHash);
          throw new LedgerRequestError("Cette opération a déjà été enregistrée; rechargez le chantier.", 409);
        }
        ids.push(id);
      }
      return { id: ids[0], movementIds: ids };
    });
    return json(result, 201);
  } catch (error) {
    return errorResponse(error);
  }
}

type ParsedMovement = ReturnType<typeof parseMovement>;
type LockedInvoice = { id: string; invoice_total_cents: string; building_id: string | null; unit_id: string | null; supplier_name: string; invoice_number: string | null; invoice_document_id: string };

/** Locks in the order of the ids, so two grouped payments sharing invoices cannot wait on each other. */
async function lockInvoices(client: PoolClient, workspaceId: string, projectId: string, invoiceIds: string[]) {
  if (!invoiceIds.length) return new Map<string, LockedInvoice>();
  const found = await client.query<LockedInvoice>(
    `SELECT i.id, i.invoice_total_cents::text, i.building_id, i.unit_id, i.supplier_name, i.invoice_number, i.invoice_document_id
     FROM app.supplier_invoice i
     JOIN app.project_document d
       ON d.workspace_id = i.workspace_id AND d.document_id = i.invoice_document_id
     WHERE i.workspace_id = $1 AND i.id = ANY($2::uuid[]) AND d.project_id = $3 AND i.deleted_at IS NULL
     ORDER BY i.id
     FOR UPDATE OF i`,
    [workspaceId, invoiceIds, projectId],
  );
  if (found.rows.length !== invoiceIds.length) throw new LedgerRequestError("Facture introuvable dans cet espace.", 404);
  return new Map(found.rows.map((invoice) => [invoice.id, invoice]));
}

async function checkAllocation(client: PoolClient, workspaceId: string, projectId: string, movement: ParsedMovement, allocation: Allocation, invoice: LockedInvoice, confirmDuplicate: boolean) {
  const label = invoiceLabel(invoice);
  const attachedElsewhere = await client.query(
    `SELECT 1 FROM app.project_movement
     WHERE workspace_id = $1 AND invoice_id = $2 AND project_id <> $3 LIMIT 1`,
    [workspaceId, invoice.id, projectId],
  );
  if (attachedElsewhere.rows.length) throw new LedgerRequestError(`La facture ${label} est déjà rattachée à un autre chantier.`, 409);
  const amount = BigInt(allocation.amountCents);
  if (movement.type === "reimbursement") {
    if ((await reimbursableCents(client, workspaceId, invoice.id)).cents < amount) {
      throw new LedgerRequestError(`Le remboursement dépasserait ce que le mandataire a payé pour la facture ${label}.`, 409);
    }
    return;
  }
  const { paid, refunded } = await invoiceBalance(client, workspaceId, invoice.id);
  if (movement.type === "supplier_refund") {
    if (paid - refunded < amount) throw new LedgerRequestError(`Le remboursement dépasserait les paiements déjà enregistrés pour la facture ${label}.`, 409);
    if (!invoice.building_id) throw new LedgerRequestError(`Rattachez la facture ${label} à un bien avant d'enregistrer son remboursement.`, 409);
    return;
  }
  if (paid + amount > BigInt(invoice.invoice_total_cents)) throw new LedgerRequestError(`Le paiement dépasserait le total de la facture ${label}.`, 409);
  if (!invoice.building_id) throw new LedgerRequestError(`Rattachez la facture ${label} à un bien avant d'enregistrer le paiement.`, 409);
  if (!confirmDuplicate) {
    await refuseMatchingExpense(client, workspaceId, invoice.building_id, { paidOn: movement.occurredOn, amountCents: allocation.amountCents });
  }
}

/** Writes one movement, with the payment or the ledger entry it carries. Returns null when its key was already used. */
async function insertMovement(
  client: PoolClient,
  context: { workspaceId: string; projectId: string; actorId: string; requestHash: string; key: string },
  movement: ParsedMovement, amountCents: number, invoice: LockedInvoice | null,
) {
  const { workspaceId, projectId, actorId, requestHash, key } = context;
  let invoicePaymentId: string | null = null;
  if (movement.type === "supplier_payment" && invoice) {
    const payment = await client.query<{ id: string }>(
      `INSERT INTO app.invoice_payment (
        workspace_id, invoice_id, paid_on, amount_cents, paid_by, proof_document_id, created_by,
        idempotency_key, idempotency_request_hash
      ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9) RETURNING id`,
      [workspaceId, invoice.id, movement.occurredOn, amountCents, movement.paidBy,
        movement.evidenceDocumentId, actorId, key, requestHash],
    );
    invoicePaymentId = payment.rows[0].id;
    const entryId = await insertInvoiceLedgerEntry(client, { ...ledgerEntryBase(workspaceId, actorId, invoice, movement, amountCents),
      entryType: "expense", externalReference: `invoice-payment-${invoicePaymentId}`, description: paymentEntryLabel(invoice.supplier_name, invoice.invoice_number) });
    await client.query("UPDATE app.invoice_payment SET financial_entry_id = $1 WHERE workspace_id = $2 AND id = $3", [entryId, workspaceId, invoicePaymentId]);
    await appendAuditEvent(client, workspaceId, actorId, "invoice_payment_created", invoicePaymentId,
      { invoiceId: invoice.id, amountCents, paidOn: movement.occurredOn, paidBy: movement.paidBy }, "invoice_payment");
  }
  const inserted = await client.query<{ id: string }>(
    `INSERT INTO app.project_movement (
      workspace_id, project_id, movement_type, occurred_on, amount_cents, invoice_id,
      invoice_payment_id, evidence_document_id, paid_in_cash, note, created_by, received_by,
      idempotency_key, idempotency_request_hash
    ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)
    ON CONFLICT (workspace_id, idempotency_key) WHERE idempotency_key IS NOT NULL DO NOTHING
    RETURNING id`,
    [workspaceId, projectId, movement.type, movement.occurredOn, amountCents,
      invoice?.id ?? null, invoicePaymentId, movement.evidenceDocumentId, movement.paidInCash, movement.note, actorId,
      movement.receivedBy, key, requestHash],
  );
  const movementId = inserted.rows[0]?.id;
  if (!movementId) return null;
  if (movement.type === "supplier_refund" && invoice) {
    const entryId = await insertInvoiceLedgerEntry(client, { ...ledgerEntryBase(workspaceId, actorId, invoice, movement, amountCents),
      entryType: "income", externalReference: `invoice-refund-${movementId}`, description: refundEntryLabel(invoice.supplier_name, invoice.invoice_number) });
    await client.query(
      "UPDATE app.project_movement SET financial_entry_id = $1 WHERE workspace_id = $2 AND id = $3",
      [entryId, workspaceId, movementId],
    );
    await appendAuditEvent(client, workspaceId, actorId, "supplier_refund_accounting_entry_created", entryId,
      { projectId, movementId, invoiceId: invoice.id, amountCents, receivedBy: movement.receivedBy }, "financial_entry");
  }
  await appendAuditEvent(client, workspaceId, actorId, "project_movement_created", movementId, {
    movementType: movement.type,
    amountCents,
    invoicePaymentId,
    invoiceId: invoice?.id ?? null,
    receivedBy: movement.receivedBy,
    groupSize: Math.max(1, movement.allocations.length),
  }, "project_movement");
  return movementId;
}

function ledgerEntryBase(workspaceId: string, actorId: string, invoice: LockedInvoice, movement: ParsedMovement, amountCents: number) {
  return {
    workspaceId, actorId, invoiceId: invoice.id, buildingId: invoice.building_id, unitId: invoice.unit_id,
    occurredOn: movement.occurredOn, amountCents, documentIds: [invoice.invoice_document_id, movement.evidenceDocumentId],
  };
}

function invoiceLabel(invoice: { supplier_name: string; invoice_number: string | null }) {
  return `${invoice.supplier_name}${invoice.invoice_number ? ` n° ${invoice.invoice_number}` : ""}`;
}

/** The first movement keeps the key of the request, so a retry finds it. The others get a key derived from it. */
function rowKey(key: string, index: number) {
  if (index === 0) return key;
  const hex = createHash("sha256").update(`${key}:${index}`).digest("hex");
  const variant = ((parseInt(hex[16], 16) & 0x3) | 0x8).toString(16);
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-${variant}${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

export async function PATCH(request: Request, { params }: RouteContext) {
  try {
    const { projectId } = await params;
    if (!isUuid(projectId)) throw new LedgerRequestError("Chantier introuvable.", 404);
    const body = await readJson(request);
    if (!isUuid(body.movementId)) throw new LedgerRequestError("Mouvement introuvable.", 404);
    if (!Object.hasOwn(body, "evidenceDocumentId")) throw new LedgerRequestError("Indiquez le nouveau justificatif ou null pour le retirer.", 422);
    const evidenceDocumentId = body.evidenceDocumentId === null || body.evidenceDocumentId === "" ? null : body.evidenceDocumentId;
    if (evidenceDocumentId !== null && !isUuid(evidenceDocumentId)) throw new LedgerRequestError("Référence de justificatif invalide.", 422);

    const result = await withAuthenticatedActor(request, async (client, _identity, actorId) => {
      const project = await client.query<{ workspace_id: string }>(
        "SELECT workspace_id FROM app.construction_project WHERE id = $1", [projectId],
      );
      if (!project.rows[0]) throw new LedgerRequestError("Chantier introuvable.", 404);
      const workspaceId = await requireOwnedWorkspace(client, project.rows[0].workspace_id);
      // The invoice is always locked before its movements.
      await client.query(
        `SELECT 1 FROM app.supplier_invoice WHERE workspace_id = $1
           AND id = (SELECT invoice_id FROM app.project_movement WHERE workspace_id = $1 AND id = $2) FOR UPDATE`,
        [workspaceId, body.movementId],
      );
      const current = await client.query<{ id: string; evidence_document_id: string | null; paid_in_cash: boolean }>(
        `SELECT id, evidence_document_id, paid_in_cash FROM app.project_movement
         WHERE workspace_id = $1 AND project_id = $2 AND id = $3 FOR UPDATE`,
        [workspaceId, projectId, body.movementId],
      );
      const movement = current.rows[0];
      if (!movement) throw new LedgerRequestError("Mouvement introuvable dans ce chantier.", 404);
      if (movement.paid_in_cash && evidenceDocumentId) throw new LedgerRequestError("Un paiement liquide ne peut pas recevoir une preuve de virement.", 422);
      if (evidenceDocumentId) {
        const document = await client.query(
          `SELECT 1 FROM app.stored_document sd
           JOIN app.project_document pd ON pd.workspace_id = sd.workspace_id AND pd.document_id = sd.id
           WHERE sd.workspace_id = $1 AND sd.id = $2 AND pd.project_id = $3`,
          [workspaceId, evidenceDocumentId, projectId],
        );
        if (!document.rows.length) throw new LedgerRequestError("Le justificatif doit être un document de ce chantier.", 404);
      }
      if (movement.evidence_document_id === evidenceDocumentId) return { id: movement.id, evidenceDocumentId, changed: false };
      await client.query(
        `UPDATE app.project_movement SET evidence_document_id = $1
         WHERE workspace_id = $2 AND project_id = $3 AND id = $4`,
        [evidenceDocumentId, workspaceId, projectId, movement.id],
      );
      await syncPaymentProof(client, workspaceId, movement.id, movement.evidence_document_id, evidenceDocumentId);
      await appendAuditEvent(client, workspaceId, actorId, "project_movement_evidence_changed", movement.id, {
        previousDocumentId: movement.evidence_document_id,
        documentId: evidenceDocumentId,
      }, "project_movement");
      return { id: movement.id, evidenceDocumentId, changed: true };
    });
    return json(result);
  } catch (error) {
    return errorResponse(error);
  }
}

export async function DELETE(request: Request, { params }: RouteContext) {
  try {
    const { projectId } = await params;
    const body = await readJson(request);
    const movementId = body.movementId;
    if (!isUuid(projectId) || !isUuid(movementId)) throw new LedgerRequestError("Mouvement introuvable.", 404);
    await withAuthenticatedActor(request, async (client, _identity, actorId) => {
      const project = await client.query<{ workspace_id: string }>("SELECT workspace_id FROM app.construction_project WHERE id = $1", [projectId]);
      if (!project.rows[0]) throw new LedgerRequestError("Chantier introuvable.", 404);
      const workspaceId = await requireOwnedWorkspace(client, project.rows[0].workspace_id);
      await cancelProjectMovement(client, workspaceId, actorId, projectId, movementId);
    });
    return json({ cancelled: true });
  } catch (error) {
    return errorResponse(error);
  }
}

function amounts(rows: Array<{ movementType: MovementType; amountCents: number }>, type: MovementType) {
  return rows.filter((row) => row.movementType === type).map(({ amountCents }) => ({ amountCents }));
}

type Allocation = { invoiceId: string; amountCents: number };
const MAX_ALLOCATIONS = 50;
/** Which movements are tied to invoices: a payment or a refund always, a reimbursement when the owner says which invoices it settles. */
const INVOICE_LINK: Record<MovementType, "required" | "optional" | "none"> = {
  advance: "none", return: "none", supplier_payment: "required", supplier_refund: "required", reimbursement: "optional",
};

function parseAllocations(body: Record<string, unknown>, type: MovementType): Allocation[] {
  if (body.invoiceId != null && body.invoiceId !== "") throw new LedgerRequestError("Indiquez les factures et leurs montants dans « allocations ».", 422);
  const raw = body.allocations ?? [];
  if (!Array.isArray(raw)) throw new LedgerRequestError("Liste de factures invalide.", 422);
  if (raw.length && INVOICE_LINK[type] === "none") {
    throw new LedgerRequestError("Seuls un paiement, un remboursement fournisseur ou un remboursement au mandataire peuvent être reliés à une facture.", 422);
  }
  if (!raw.length && type === "supplier_payment") throw new LedgerRequestError("Sélectionnez la facture payée pour enregistrer le paiement au registre annuel.", 422);
  if (!raw.length && type === "supplier_refund") throw new LedgerRequestError("Sélectionnez la facture concernée par le remboursement.", 422);
  if (raw.length > MAX_ALLOCATIONS) throw new LedgerRequestError(`Un mouvement peut couvrir ${MAX_ALLOCATIONS} factures au plus.`, 422);
  const seen = new Set<string>();
  return raw.map((item: unknown) => {
    const { invoiceId, amountCents } = (item && typeof item === "object" ? item : {}) as Record<string, unknown>;
    if (!isUuid(invoiceId)) throw new LedgerRequestError("Référence de facture invalide.", 422);
    if (seen.has(invoiceId)) throw new LedgerRequestError("Une facture apparaît deux fois dans le mouvement.", 422);
    seen.add(invoiceId);
    if (!Number.isSafeInteger(amountCents) || (amountCents as number) <= 0) {
      throw new LedgerRequestError("Le montant de chaque facture doit être positif et en centimes entiers.", 422);
    }
    return { invoiceId, amountCents: amountCents as number };
  });
}

function parseMovement(body: Record<string, unknown>) {
  if (!MOVEMENT_TYPES.includes(body.type as MovementType)) throw new LedgerRequestError("Type de mouvement invalide.", 422);
  const type = body.type as MovementType;
  if (typeof body.occurredOn !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(body.occurredOn)) {
    throw new LedgerRequestError("Date de mouvement invalide.", 422);
  }
  const date = new Date(`${body.occurredOn}T00:00:00.000Z`);
  if (!Number.isFinite(date.getTime()) || date.toISOString().slice(0, 10) !== body.occurredOn) {
    throw new LedgerRequestError("Date de mouvement invalide.", 422);
  }
  const allocations = parseAllocations(body, type);
  // With invoices, the amount is the sum of their shares. Accepting both could record two different totals.
  if (allocations.length && body.amountCents !== undefined) throw new LedgerRequestError("Indiquez le montant de chaque facture, sans montant global.", 422);
  const amountCents = allocations.length ? allocations.reduce((total, allocation) => total + allocation.amountCents, 0) : body.amountCents;
  if (!Number.isSafeInteger(amountCents) || (amountCents as number) <= 0) {
    throw new LedgerRequestError("Le montant doit être positif et en centimes entiers.", 422);
  }
  if (body.paidBy !== undefined && body.paidBy !== "owner" && body.paidBy !== "mandatary" && body.paidBy !== "other") {
    throw new LedgerRequestError("Payeur de facture invalide.", 422);
  }
  const evidenceDocumentId = body.evidenceDocumentId == null || body.evidenceDocumentId === "" ? null : body.evidenceDocumentId;
  if (evidenceDocumentId !== null && !isUuid(evidenceDocumentId)) throw new LedgerRequestError("Référence de justificatif invalide.", 422);
  const paidInCash = body.paidInCash === true;
  if (body.paidInCash !== undefined && typeof body.paidInCash !== "boolean") throw new LedgerRequestError("Mode de paiement invalide.", 422);
  if (type === "supplier_refund" && !evidenceDocumentId) throw new LedgerRequestError("Joignez le justificatif du remboursement effectivement reçu.", 422);
  if (paidInCash && evidenceDocumentId && type !== "supplier_refund") throw new LedgerRequestError("Un paiement liquide n'a pas de preuve de virement.", 422);
  // Only a supplier payment stores its payer. Accepting one elsewhere would lose it silently.
  if (type !== "supplier_payment" && body.paidBy !== undefined) throw new LedgerRequestError("Seul un paiement fournisseur a un payeur à renseigner.", 422);
  // A guess here would turn a purchase made by the owner into a debt to the mandatary.
  if (type === "supplier_payment" && body.paidBy === undefined) throw new LedgerRequestError("Choisissez qui a payé la facture.", 422);
  const paidBy = body.paidBy === "owner" || body.paidBy === "mandatary" || body.paidBy === "other" ? body.paidBy : null;
  if (body.receivedBy !== undefined && body.receivedBy !== "owner" && body.receivedBy !== "mandatary" && body.receivedBy !== "other") {
    throw new LedgerRequestError("Destinataire du remboursement invalide.", 422);
  }
  if (type !== "supplier_refund" && body.receivedBy !== undefined) {
    throw new LedgerRequestError("Seul un remboursement fournisseur a un destinataire à renseigner.", 422);
  }
  const receivedBy = body.receivedBy === "owner" || body.receivedBy === "mandatary" || body.receivedBy === "other" ? body.receivedBy : null;
  if (type === "supplier_refund" && !receivedBy) throw new LedgerRequestError("Indiquez qui a reçu le remboursement.", 422);
  if (body.note != null && (typeof body.note !== "string" || body.note.length > 1000 || body.note.includes("\0"))) {
    throw new LedgerRequestError("La note est invalide.", 422);
  }
  return {
    type,
    occurredOn: body.occurredOn,
    amountCents: amountCents as number,
    allocations,
    evidenceDocumentId: evidenceDocumentId as string | null,
    paidInCash,
    paidBy,
    receivedBy,
    note: typeof body.note === "string" && body.note.trim() ? body.note.trim() : null,
  };
}

function safeCents(value: string) {
  const amount = Number(value);
  if (!Number.isSafeInteger(amount) || amount < 0) throw new Error("Stored debours amount is outside the supported range.");
  return amount;
}

function hashRequest(value: unknown) {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex");
}

async function findIdempotentMovement(client: PoolClient, workspaceId: string, idempotencyKey: string) {
  const result = await client.query<{ id: string; created_by: string | null; idempotency_request_hash: string }>(
    `SELECT id, created_by, idempotency_request_hash FROM app.project_movement
     WHERE workspace_id = $1 AND idempotency_key = $2`, [workspaceId, idempotencyKey],
  );
  return result.rows[0] ?? null;
}

function replayMovement(previous: { id: string; created_by: string | null; idempotency_request_hash: string }, actorId: string, requestHash: string) {
  if (previous.created_by !== actorId || previous.idempotency_request_hash?.trim() !== requestHash) {
    throw new LedgerRequestError("Cette clé de reprise a déjà servi à une autre opération.", 409);
  }
  return { id: previous.id, replayed: true };
}

async function readJson(request: Request) {
  const text = await readUtf8Body(request, MAX_BODY_BYTES);
  try {
    const value: unknown = JSON.parse(text);
    if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error();
    return value as Record<string, unknown>;
  } catch {
    throw new LedgerRequestError("Corps JSON invalide.", 400);
  }
}

function json(value: unknown, status = 200) {
  return Response.json(value, { status, headers: { "Cache-Control": "private, no-store" } });
}

function errorResponse(error: unknown) {
  if (error instanceof RequestBodyError) return json({ error: error.message }, error.status);
  if (error instanceof LedgerRequestError) return json({ error: error.message, ...error.details }, error.status);
  if (error instanceof RequestAuthorizationError) return json({ error: error.message }, error.status);
  if (error instanceof AccessConfigurationError) return json({ error: "Authentication is not configured." }, 503);
  if ((error as { code?: string } | null)?.code === "23505") return json({ error: "Cette opération a déjà été enregistrée ou sa clé de reprise a déjà été utilisée." }, 409);
  if ((error as { code?: string } | null)?.code === "23503") return json({ error: "Les références du mouvement sont invalides." }, 422);
  logFailure("Project debours request failed.", error);
  return json({ error: "Le suivi des débours est indisponible." }, 503);
}
