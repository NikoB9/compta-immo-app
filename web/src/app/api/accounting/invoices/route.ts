import { createHash, randomUUID } from "node:crypto";
import { AccessConfigurationError } from "@/server/auth/cloudflare-access";
import { RequestAuthorizationError, withAuthenticatedActor } from "@/server/auth/authenticated-actor";
import { lockInvoiceCreation, refuseDuplicateInvoice } from "@/server/ledger/duplicates";
import { appendAuditEvent, isUuid, LedgerRequestError, requireOwnedWorkspace } from "@/server/ledger/repository";
import {
  detectDocumentMediaType, makeDocumentObjectKey, MAX_DOCUMENT_BYTES, PrivateDocumentError,
  removePrivateDocument, sanitizeDocumentFilename, writePrivateDocument,
} from "@/server/documents/private-store";

export const runtime = "nodejs";
const MAX_MULTIPART_BYTES = MAX_DOCUMENT_BYTES + 128 * 1024;

export async function GET(request: Request) {
  try {
    const url = new URL(request.url);
    const workspaceId = url.searchParams.get("workspaceId");
    const year = url.searchParams.get("year");
    if (!/^\d{4}$/.test(year ?? "") || Number(year) < 1900 || Number(year) > 2200) {
      throw new LedgerRequestError("Année fiscale invalide.", 422);
    }
    const invoices = await withAuthenticatedActor(request, async (client) => {
      const ownerWorkspaceId = await requireOwnedWorkspace(client, workspaceId);
      const result = await client.query(
        `SELECT i.id, i.supplier_name AS "supplierName", i.invoice_number AS "invoiceNumber",
                i.invoice_date::text AS "invoiceDate", i.invoice_total_cents::text AS "totalCents",
                i.building_id AS "buildingId", i.unit_id AS "unitId", u.unit_ref AS "unitRef",
                i.invoice_document_id AS "documentId", d.original_filename AS "filename",
                i.extraction_status AS "reviewStatus", p.id AS "projectId", p.name AS "projectName",
                ocr.recognized_text AS "ocrText",
                COALESCE(ocr_lines.items, '[]'::json) AS "ocrLines",
                COALESCE((SELECT json_agg(json_build_object('id', pay.id, 'paidOn', pay.paid_on, 'amountCents', pay.amount_cents::text,
                  'paidBy', pay.paid_by) ORDER BY pay.paid_on, pay.created_at) FROM app.invoice_payment pay
                  WHERE pay.workspace_id = i.workspace_id AND pay.invoice_id = i.id), '[]'::json) AS payments,
                COALESCE((SELECT sum(m.amount_cents) FROM app.project_movement m WHERE m.workspace_id = i.workspace_id
                  AND m.invoice_id = i.id AND m.movement_type = 'supplier_refund'), 0)::text AS "refundedCents",
                (COALESCE((SELECT sum(pay.amount_cents) FROM app.invoice_payment pay
                  WHERE pay.workspace_id = i.workspace_id AND pay.invoice_id = i.id), 0)
                 + COALESCE((SELECT sum(m.amount_cents) FROM app.project_movement m
                  WHERE m.workspace_id = i.workspace_id AND m.invoice_id = i.id
                    AND m.movement_type = 'supplier_payment' AND m.invoice_payment_id IS NULL), 0))::text AS "paidCents"
         FROM app.supplier_invoice i
         JOIN app.stored_document d ON d.workspace_id = i.workspace_id AND d.id = i.invoice_document_id
         LEFT JOIN app.unit u ON u.workspace_id = i.workspace_id AND u.id = i.unit_id
         LEFT JOIN LATERAL (
           SELECT left(recognized_text, 12000) AS recognized_text FROM app.invoice_extraction_run r
           WHERE r.workspace_id = i.workspace_id AND r.invoice_id = i.id
           ORDER BY r.created_at DESC, r.id DESC LIMIT 1
         ) ocr ON true
         LEFT JOIN LATERAL (
           SELECT json_agg(json_build_object(
             'id', li.id, 'lineNumber', li.line_number, 'description', li.description,
             'quantity', trim_scale(li.quantity)::text, 'unit', li.unit,
             'unitPriceCents', li.unit_price_cents::text, 'amountBasis', li.amount_basis,
             'taxRateBasisPoints', li.tax_rate_basis_points,
             'taxAmountCents', li.tax_amount_cents::text, 'lineTotalCents', li.line_total_cents::text,
             'sourcePage', li.source_page, 'confidence', li.confidence::text,
             'source', li.extracted_fields->>'source', 'reviewStatus', li.review_status
           ) ORDER BY li.line_number) AS items
           FROM app.invoice_line_item li WHERE li.workspace_id = i.workspace_id AND li.invoice_id = i.id
         ) ocr_lines ON true
         LEFT JOIN LATERAL (
           SELECT cp.id, cp.name FROM app.project_document pd
           JOIN app.construction_project cp ON cp.workspace_id = pd.workspace_id AND cp.id = pd.project_id
           WHERE pd.workspace_id = i.workspace_id AND pd.document_id = i.invoice_document_id
           ORDER BY pd.created_at LIMIT 1
         ) p ON true
         WHERE i.workspace_id = $1 AND i.deleted_at IS NULL AND i.building_id IS NOT NULL
           AND ((i.invoice_date IS NOT NULL AND extract(year FROM i.invoice_date) = $2)
             OR (i.invoice_date IS NULL AND extract(year FROM i.created_at) = $2)
             OR EXISTS (SELECT 1 FROM app.invoice_payment py WHERE py.workspace_id = i.workspace_id AND py.invoice_id = i.id AND extract(year FROM py.paid_on) = $2)
             OR (extract(year FROM COALESCE(i.invoice_date, i.created_at::date)) < $2 AND i.invoice_total_cents > (
               COALESCE((SELECT sum(py.amount_cents) FROM app.invoice_payment py WHERE py.workspace_id = i.workspace_id AND py.invoice_id = i.id), 0)
               + COALESCE((SELECT sum(m.amount_cents) FROM app.project_movement m WHERE m.workspace_id = i.workspace_id AND m.invoice_id = i.id
                 AND m.movement_type = 'supplier_payment' AND m.invoice_payment_id IS NULL), 0))))
         ORDER BY i.invoice_date DESC NULLS LAST, i.created_at DESC, i.id`,
        [ownerWorkspaceId, Number(year)],
      );
      return result.rows.map((row) => ({
        ...row,
        totalCents: safeCents(String(row.totalCents)),
        paidCents: safeCents(String(row.paidCents)),
        refundedCents: safeCents(String(row.refundedCents)),
        payments: (row.payments as Array<Record<string, unknown>>).map((payment) => ({ ...payment, amountCents: safeCents(String(payment.amountCents)) })),
        ocrLines: (row.ocrLines as Array<Record<string, unknown>>).map((line) => ({
          ...line,
          unitPriceCents: line.unitPriceCents == null ? null : safeCents(String(line.unitPriceCents)),
          taxAmountCents: line.taxAmountCents == null ? null : safeCents(String(line.taxAmountCents)),
          lineTotalCents: line.lineTotalCents == null ? null : safeCents(String(line.lineTotalCents)),
          taxRateBasisPoints: line.taxRateBasisPoints == null ? null : Number(line.taxRateBasisPoints),
          lineNumber: Number(line.lineNumber),
          sourcePage: line.sourcePage == null ? null : Number(line.sourcePage),
          confidence: line.confidence == null ? null : Number(line.confidence),
        })),
      }));
    });
    return json(invoices);
  } catch (error) { return errorResponse(error); }
}

export async function POST(request: Request) {
  let objectKey: string | undefined;
  let fileWritten = false;
  let databaseCommitted = false;
  try {
    const length = Number(request.headers.get("content-length") ?? 0);
    if (length > MAX_MULTIPART_BYTES) throw new PrivateDocumentError("Le fichier dépasse la limite de 25 Mio.", 413);
    const form = await request.formData();
    const workspaceId = text(form, "workspaceId", 64);
    const idempotencyKey = text(form, "idempotencyKey", 64);
    const buildingId = text(form, "buildingId", 64);
    const unitId = optionalText(form, "unitId", 64);
    const projectId = optionalText(form, "projectId", 64);
    const supplierName = text(form, "supplierName", 300).trim();
    const invoiceNumber = optionalText(form, "invoiceNumber", 120);
    const invoiceDate = optionalText(form, "invoiceDate", 10);
    const totalCents = Number(text(form, "totalCents", 24));
    const file = form.get("file");
    if (!isUuid(workspaceId) || !isUuid(idempotencyKey) || !isUuid(buildingId) || (unitId && !isUuid(unitId)) || (projectId && !isUuid(projectId))) {
      throw new LedgerRequestError("Adresse, lot ou chantier invalide.", 422);
    }
    if (!supplierName || supplierName.includes("\0")) throw new LedgerRequestError("Le fournisseur est obligatoire.", 422);
    if (!Number.isSafeInteger(totalCents) || totalCents <= 0) throw new LedgerRequestError("Le total doit être positif et en centimes.", 422);
    if (invoiceDate && !validDate(invoiceDate)) throw new LedgerRequestError("Date de facture invalide.", 422);
    if (!(file instanceof File) || file.size <= 0 || file.size > MAX_DOCUMENT_BYTES) {
      throw new PrivateDocumentError("Ajoutez un PDF ou une image de facture de 25 Mio maximum.", file instanceof File && file.size > MAX_DOCUMENT_BYTES ? 413 : 400);
    }
    const bytes = new Uint8Array(await file.arrayBuffer());
    const mediaType = detectDocumentMediaType(bytes);
    const originalFilename = sanitizeDocumentFilename(file.name || "facture");
    const documentSha256 = createHash("sha256").update(bytes).digest("hex");
    const requestHash = createHash("sha256").update(JSON.stringify({
      buildingId, unitId, projectId, supplierName, invoiceNumber, invoiceDate, totalCents, originalFilename, documentSha256,
    })).digest("hex");
    const documentId = randomUUID();
    const invoiceId = randomUUID();
    objectKey = makeDocumentObjectKey(workspaceId, documentId);

    const result = await withAuthenticatedActor(request, async (client, _identity, actorId) => {
      const ownerWorkspaceId = await requireOwnedWorkspace(client, workspaceId);
      await lockInvoiceCreation(client, ownerWorkspaceId);
      const previousInvoice = await client.query<{
        id: string; invoice_document_id: string; original_filename: string; created_by: string | null; idempotency_request_hash: string;
      }>(
        `SELECT i.id, i.invoice_document_id, d.original_filename, i.created_by, i.idempotency_request_hash
         FROM app.supplier_invoice i
         JOIN app.stored_document d ON d.workspace_id = i.workspace_id AND d.id = i.invoice_document_id
         WHERE i.workspace_id = $1 AND i.idempotency_key = $2`,
        [ownerWorkspaceId, idempotencyKey],
      );
      if (previousInvoice.rows[0]) {
        const previous = previousInvoice.rows[0];
        if (previous.created_by !== actorId || previous.idempotency_request_hash?.trim() !== requestHash) {
          throw new LedgerRequestError("Cette clé de reprise a déjà servi à une autre opération.", 409);
        }
        return { id: previous.id, documentId: previous.invoice_document_id, filename: previous.original_filename, replayed: true };
      }
      const location = await client.query<{ building_id: string; active: boolean }>(
        `SELECT building_id, active FROM app.unit WHERE workspace_id = $1 AND id = $2`, [ownerWorkspaceId, unitId],
      );
      if (unitId && location.rows[0]?.building_id !== buildingId) throw new LedgerRequestError("Le lot ne correspond pas à cette adresse.", 422);
      if (unitId && !location.rows[0]?.active) throw new LedgerRequestError("Réactivez ce lot avant de lui rattacher une facture.", 409);
      const building = await client.query("SELECT 1 FROM app.building_address WHERE workspace_id = $1 AND id = $2 AND active", [ownerWorkspaceId, buildingId]);
      if (!building.rows[0]) throw new LedgerRequestError("Adresse inconnue dans cet espace.", 422);
      if (projectId) {
        const project = await client.query<{ building_id: string }>(
          "SELECT building_id FROM app.construction_project WHERE workspace_id = $1 AND id = $2 AND status = 'active'", [ownerWorkspaceId, projectId],
        );
        if (!project.rows[0] || project.rows[0].building_id !== buildingId) throw new LedgerRequestError("Le chantier ne correspond pas à cette adresse.", 422);
      }
      if (form.get("confirmDuplicate") !== "true") {
        await refuseDuplicateInvoice(client, ownerWorkspaceId, { supplierName, invoiceNumber, totalCents, sha256: documentSha256 });
      }
      await writePrivateDocument(objectKey!, bytes);
      fileWritten = true;
      await client.query(
        `INSERT INTO app.stored_document (id, workspace_id, object_key, original_filename, media_type, byte_size, sha256, uploaded_by)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
        [documentId, ownerWorkspaceId, objectKey, originalFilename, mediaType, bytes.byteLength, documentSha256, actorId],
      );
      await client.query(
        `INSERT INTO app.supplier_invoice (id, workspace_id, building_id, unit_id, supplier_name, invoice_number,
          invoice_date, invoice_total_cents, invoice_document_id, extraction_status, created_by,
          idempotency_key, idempotency_request_hash)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, 'needs_review', $10, $11, $12)`,
        [invoiceId, ownerWorkspaceId, buildingId, unitId, supplierName, invoiceNumber, invoiceDate, totalCents,
          documentId, actorId, idempotencyKey, requestHash],
      );
      if (projectId) {
        await client.query(
          `INSERT INTO app.project_document (workspace_id, project_id, document_id, shared_by)
           VALUES ($1, $2, $3, $4) ON CONFLICT (project_id, document_id) DO NOTHING`,
          [ownerWorkspaceId, projectId, documentId, actorId],
        );
      }
      await appendAuditEvent(client, ownerWorkspaceId, actorId, "accounting_invoice_created", invoiceId,
        { totalCents, buildingId, projectId }, "supplier_invoice");
      return { id: invoiceId, documentId, filename: originalFilename, replayed: false };
    });
    databaseCommitted = true;
    return json(result, 201);
  } catch (error) {
    if (objectKey && fileWritten && !databaseCommitted) {
      try { await removePrivateDocument(objectKey); } catch { console.error("Unable to remove an unlinked private document file."); }
    }
    return errorResponse(error);
  }
}

function text(form: FormData, key: string, max: number) {
  const value = form.get(key);
  if (typeof value !== "string" || value.length > max || value.includes("\0")) throw new LedgerRequestError(`Champ ${key} invalide.`, 422);
  return value;
}
function optionalText(form: FormData, key: string, max: number) {
  const value = form.get(key);
  if (value == null || value === "") return null;
  if (typeof value !== "string" || value.length > max || value.includes("\0")) throw new LedgerRequestError(`Champ ${key} invalide.`, 422);
  return value;
}
function validDate(value: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00.000Z`);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
}
function safeCents(value: string) {
  const cents = Number(value);
  if (!Number.isSafeInteger(cents) || cents < 0) throw new Error("Stored invoice amount is outside the supported range.");
  return cents;
}
function json(value: unknown, status = 200) { return Response.json(value, { status, headers: { "Cache-Control": "private, no-store" } }); }
function errorResponse(error: unknown) {
  if (error instanceof LedgerRequestError) return json({ error: error.message, ...error.details }, error.status);
  if (error instanceof PrivateDocumentError || error instanceof RequestAuthorizationError) return json({ error: error.message }, error.status);
  if (error instanceof AccessConfigurationError) return json({ error: "Authentication is not configured." }, 503);
  if ((error as { code?: string } | null)?.code === "23503") return json({ error: "Adresse, lot ou chantier invalide." }, 422);
  if ((error as { code?: string } | null)?.code === "23505") return json({ error: "Cette facture est déjà enregistrée." }, 409);
  console.error("Accounting invoice request failed.");
  return json({ error: "La facture n'a pas pu être enregistrée." }, 503);
}
