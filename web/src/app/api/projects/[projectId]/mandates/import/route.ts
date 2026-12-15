import { createHash, randomUUID } from "node:crypto";
import { AccessConfigurationError } from "@/server/auth/cloudflare-access";
import { RequestAuthorizationError, withAuthenticatedActor } from "@/server/auth/authenticated-actor";
import { appendAuditEvent, isUuid, LedgerRequestError, requireOwnedWorkspace } from "@/server/ledger/repository";
import { detectDocumentMediaType, makeDocumentObjectKey, MAX_DOCUMENT_BYTES, PrivateDocumentError, removePrivateDocument, sanitizeDocumentFilename, writePrivateDocument } from "@/server/documents/private-store";

export const runtime = "nodejs";
type Context = { params: Promise<{ projectId: string }> };

export async function POST(request: Request, { params }: Context) {
  let objectKey: string | undefined;
  let fileWritten = false;
  let committed = false;
  try {
    const { projectId } = await params;
    if (!isUuid(projectId)) throw new LedgerRequestError("Chantier introuvable.", 404);
    const form = await request.formData();
    const file = form.get("file");
    const title = form.get("title");
    if (!(file instanceof File) || typeof title !== "string" || !title.trim() || title.trim().length > 200) {
      throw new LedgerRequestError("Choisissez un PDF et renseignez son titre.", 422);
    }
    if (file.size < 1) throw new LedgerRequestError("Le PDF est vide.", 422);
    if (file.size > MAX_DOCUMENT_BYTES) throw new PrivateDocumentError("Le PDF dépasse la limite de 25 Mio.", 413);
    const bytes = new Uint8Array(await file.arrayBuffer());
    if (detectDocumentMediaType(bytes) !== "application/pdf") throw new PrivateDocumentError("Le document du mandat doit être un PDF.", 415);
    const rawAmount = form.get("amountLimitCents");
    const rawAmountSource = form.get("amountLimitSource");
    const rawEvidence = form.get("amountLimitEvidence");
    const amountLimitCents = typeof rawAmount === "string" && rawAmount.trim() ? Number(rawAmount) : null;
    if (amountLimitCents !== null && (!Number.isSafeInteger(amountLimitCents) || amountLimitCents <= 0)) {
      throw new LedgerRequestError("Le plafond proposé doit être un montant positif en centimes.", 422);
    }
    if (amountLimitCents !== null && rawAmountSource !== "local_ocr" && rawAmountSource !== "manual") throw new LedgerRequestError("La provenance du plafond est invalide.", 422);
    const amountLimitEvidence = typeof rawEvidence === "string" ? rawEvidence.trim().slice(0, 1000) : "";
    const filename = sanitizeDocumentFilename(file.name);
    const documentId = randomUUID();
    const result = await withAuthenticatedActor(request, async (client, _identity, actorId) => {
      const project = await client.query<{ workspace_id: string }>("SELECT workspace_id FROM app.construction_project WHERE id = $1", [projectId]);
      if (!project.rows[0]) throw new LedgerRequestError("Chantier introuvable.", 404);
      const workspaceId = await requireOwnedWorkspace(client, project.rows[0].workspace_id);
      const key = makeDocumentObjectKey(workspaceId, documentId);
      objectKey = key;
      await writePrivateDocument(key, bytes);
      fileWritten = true;
      const sha256 = createHash("sha256").update(bytes).digest("hex");
      await client.query(`INSERT INTO app.stored_document (id, workspace_id, object_key, original_filename, media_type, byte_size, sha256, uploaded_by)
        VALUES ($1,$2,$3,$4,'application/pdf',$5,$6,$7)`, [documentId, workspaceId, key, filename, bytes.byteLength, sha256, actorId]);
      await client.query(`INSERT INTO app.project_document (workspace_id, project_id, document_id, shared_by)
        VALUES ($1,$2,$3,$4)`, [workspaceId, projectId, documentId, actorId]);
      const inserted = await client.query<{ id: string; title: string; createdAt: string }>(`INSERT INTO app.project_mandate
        (workspace_id, project_id, title, mandate_data, content_sha256, created_by, source_document_id,
         amount_limit_cents, amount_limit_source, amount_limit_review_status, amount_limit_evidence,
         amount_limit_reviewed_at, amount_limit_reviewed_by)
        VALUES ($1,$2,$3,NULL,NULL,$4,$5,$6,$7,$8,$9,$10,$11) RETURNING id,title,created_at AS "createdAt"`,
        [workspaceId, projectId, title.trim(), actorId, documentId, amountLimitCents, amountLimitCents === null ? null : rawAmountSource,
          amountLimitCents === null ? null : rawAmountSource === "manual" ? "confirmed" : "needs_review",
          amountLimitCents === null ? null : amountLimitEvidence || null, amountLimitCents !== null && rawAmountSource === "manual" ? new Date() : null,
          amountLimitCents !== null && rawAmountSource === "manual" ? actorId : null]);
      await appendAuditEvent(client, workspaceId, actorId, "project_mandate_pdf_imported", inserted.rows[0].id,
        { documentId, sha256, byteSize: bytes.byteLength }, "project_mandate");
      return { ...inserted.rows[0], documentId, originalFilename: filename, sha256, imported: true };
    });
    committed = true;
    return Response.json(result, { status: 201, headers: { "Cache-Control": "private, no-store" } });
  } catch (error) {
    if (objectKey && fileWritten && !committed) await removePrivateDocument(objectKey).catch(() => undefined);
    if (error instanceof LedgerRequestError || error instanceof RequestAuthorizationError || error instanceof PrivateDocumentError) return json({ error: error.message }, error.status);
    if (error instanceof AccessConfigurationError) return json({ error: "Authentication is not configured." }, 503);
    console.error("Mandate PDF import failed.");
    return json({ error: "L’import du PDF du mandat a échoué." }, 503);
  }
}

function json(value: unknown, status: number) { return Response.json(value, { status, headers: { "Cache-Control": "private, no-store" } }); }
