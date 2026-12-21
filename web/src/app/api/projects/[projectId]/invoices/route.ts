import { AccessConfigurationError } from "@/server/auth/cloudflare-access";
import { createHash } from "node:crypto";
import { RequestAuthorizationError, withAuthenticatedActor } from "@/server/auth/authenticated-actor";
import { logFailure } from "@/server/http/log-failure";
import { readUtf8Body, RequestBodyError } from "@/server/http/request-body";
import { lockInvoiceCreation, refuseDuplicateInvoice } from "@/server/ledger/duplicates";
import { appendAuditEvent, isUuid, LedgerRequestError, requireActiveProject } from "@/server/ledger/repository";

export const runtime = "nodejs";
const MAX_BODY_BYTES = 16 * 1024;
type RouteContext = { params: Promise<{ projectId: string }> };

export async function POST(request: Request, { params }: RouteContext) {
  try {
    const { projectId } = await params;
    if (!isUuid(projectId)) throw new LedgerRequestError("Chantier introuvable.", 404);
    const body = await readJson(request);
    const supplierName = body.supplierName;
    if (typeof supplierName !== "string" || !supplierName.trim() || supplierName.length > 300 || supplierName.includes("\0")) {
      throw new LedgerRequestError("Le nom du fournisseur est invalide.", 422);
    }
    if (!Number.isSafeInteger(body.totalCents) || (body.totalCents as number) <= 0) {
      throw new LedgerRequestError("Le montant de la facture doit être positif et en centimes entiers.", 422);
    }
    if (!isUuid(body.documentId)) throw new LedgerRequestError("Ajoutez d'abord le fichier de la facture.", 422);
    if (!isUuid(body.idempotencyKey)) throw new LedgerRequestError("Clé de reprise invalide.", 422);
    const invoiceNumber = optionalText(body.invoiceNumber, 120, "Numéro de facture");
    const invoiceDate = body.invoiceDate == null || body.invoiceDate === "" ? null : body.invoiceDate;
    if (invoiceDate !== null && (typeof invoiceDate !== "string" || !validDate(invoiceDate))) {
      throw new LedgerRequestError("Date de facture invalide.", 422);
    }
    if (body.receipted !== undefined && typeof body.receipted !== "boolean") throw new LedgerRequestError("Indication « acquittée » invalide.", 422);
    const receipted = body.receipted === true;
    const requestHash = createHash("sha256").update(JSON.stringify({
      projectId, supplierName: supplierName.trim(), invoiceNumber, invoiceDate,
      totalCents: body.totalCents, documentId: body.documentId, receipted,
    })).digest("hex");
    const idempotencyKey = body.idempotencyKey;

    const invoice = await withAuthenticatedActor(request, async (client, _identity, actorId) => {
      const { workspaceId, buildingId } = await requireActiveProject(client, projectId);
      await lockInvoiceCreation(client, workspaceId);
      const previousInvoice = await client.query<{
        id: string; created_by: string | null; idempotency_request_hash: string;
      }>(
        `SELECT id, created_by, idempotency_request_hash FROM app.supplier_invoice
         WHERE workspace_id = $1 AND idempotency_key = $2`, [workspaceId, idempotencyKey],
      );
      if (previousInvoice.rows[0]) {
        const previous = previousInvoice.rows[0];
        if (previous.created_by !== actorId || previous.idempotency_request_hash?.trim() !== requestHash) {
          throw new LedgerRequestError("Cette clé de reprise a déjà servi à une autre opération.", 409);
        }
        return { id: previous.id, replayed: true };
      }
      const document = await client.query<{ sha256: string }>(
        `SELECT trim(d.sha256) AS sha256 FROM app.project_document pd
         JOIN app.stored_document d ON d.workspace_id = pd.workspace_id AND d.id = pd.document_id
         WHERE pd.workspace_id = $1 AND pd.project_id = $2 AND pd.document_id = $3`,
        [workspaceId, projectId, body.documentId],
      );
      if (!document.rows[0]) throw new LedgerRequestError("La facture doit être téléversée dans ce chantier.", 422);
      // Serialize submissions for this document before checking the uniqueness rule.
      await client.query(`SELECT pg_advisory_xact_lock(hashtextextended($1, 0))`, [body.documentId]);
      const duplicate = await client.query<{ id: string; deleted_at: string | null }>(
        `SELECT id, deleted_at FROM app.supplier_invoice
         WHERE workspace_id = $1 AND invoice_document_id = $2 FOR UPDATE`,
        [workspaceId, body.documentId],
      );
      if (duplicate.rows[0]) {
        const existing = duplicate.rows[0];
        if (!existing.deleted_at) throw new LedgerRequestError("Ce fichier est déjà enregistré comme facture.", 409);
        throw new LedgerRequestError(
          "Ce fichier est lié à une facture supprimée. Rétablissez cette facture explicitement avant de réutiliser le fichier.",
          409,
        );
      }
      if (body.confirmDuplicate !== true) {
        await refuseDuplicateInvoice(client, workspaceId, {
          supplierName, invoiceNumber, totalCents: body.totalCents as number, sha256: document.rows[0].sha256,
        });
      }
      const created = await client.query<{ id: string }>(
        `INSERT INTO app.supplier_invoice (
          workspace_id, building_id, supplier_name, invoice_number, invoice_date,
          invoice_total_cents, invoice_document_id, extraction_status, created_by,
          idempotency_key, idempotency_request_hash, receipted
        ) VALUES ($1, $2, $3, $4, $5, $6, $7, 'needs_review', $8, $9, $10, $11) RETURNING id`,
        [workspaceId, buildingId, supplierName.trim(), invoiceNumber, invoiceDate,
          body.totalCents, body.documentId, actorId, idempotencyKey, requestHash, receipted],
      );
      await appendAuditEvent(client, workspaceId, actorId, "project_invoice_created", created.rows[0].id, {
        amountCents: body.totalCents as number, receipted,
      }, "supplier_invoice");
      return { id: created.rows[0].id, replayed: false };
    });
    return json(invoice, 201);
  } catch (error) {
    return errorResponse(error);
  }
}

function optionalText(value: unknown, max: number, label: string) {
  if (value == null || value === "") return null;
  if (typeof value !== "string" || value.length > max || value.includes("\0")) {
    throw new LedgerRequestError(`${label} invalide.`, 422);
  }
  return value.trim() || null;
}

function validDate(value: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00.000Z`);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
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
  if ((error as { code?: string } | null)?.code === "23505") return json({ error: "Cette facture a déjà été enregistrée." }, 409);
  if ((error as { code?: string } | null)?.code === "23503") return json({ error: "Les références de facture sont invalides." }, 422);
  logFailure("Project invoice request failed.", error);
  return json({ error: "La facture n'a pas pu être enregistrée." }, 503);
}
