import { createHash } from "node:crypto";
import { AccessConfigurationError } from "@/server/auth/cloudflare-access";
import { RequestAuthorizationError, withAuthenticatedActor } from "@/server/auth/authenticated-actor";
import { mandateDataSha256, renderMandatePdf, type MandatePdfData } from "@/server/mandate-pdf";
import { detectDocumentMediaType, PrivateDocumentError, readPrivateDocument } from "@/server/documents/private-store";
import { MAX_SIGNATURE_IMAGE_BYTES, type SignatureImageMediaType } from "@/server/mandate-signature-image";
import { contentDisposition } from "@/server/http/content-disposition";
import { logFailure } from "@/server/http/log-failure";
import { isUuid, LedgerRequestError, requireOwnedWorkspace } from "@/server/ledger/repository";

export const runtime = "nodejs";
type RouteContext = { params: Promise<{ projectId: string; mandateId: string }> };

export async function GET(request: Request, { params }: RouteContext) {
  try {
    const { projectId, mandateId } = await params;
    if (!isUuid(projectId) || !isUuid(mandateId)) throw new LedgerRequestError("Mandat introuvable.", 404);
    const mandate = await withAuthenticatedActor(request, async (client) => {
      const result = await client.query<MandatePdfData & { sourceDocumentId: string | null; archivedAt: string | null; workspaceId: string; objectKey: string | null; originalFilename: string | null; sha256: string | null }>(
        `SELECT m.title, m.created_at::text AS "createdAt", m.content_sha256 AS "contentSha256",
                m.mandate_data AS "mandateData",
                m.source_document_id AS "sourceDocumentId", m.archived_at AS "archivedAt", m.workspace_id AS "workspaceId", d.object_key AS "objectKey",
                d.original_filename AS "originalFilename", d.sha256,
                COALESCE((SELECT json_agg(json_build_object(
                  'partyRole', s.party_role, 'signerEmail', s.signer_email, 'signerName', s.signer_name,
                  'consentText', s.consent_text, 'signedAt', s.signed_at,
                  'signatureImageDocumentId', s.signature_image_document_id,
                  'signatureObjectKey', sd.object_key, 'signatureMediaType', sd.media_type,
                  'signatureByteSize', sd.byte_size, 'signatureSha256', sd.sha256
                ) ORDER BY s.signed_at)
                FROM app.project_mandate_signature s
                LEFT JOIN app.stored_document sd ON sd.id = s.signature_image_document_id AND sd.workspace_id = s.workspace_id
                WHERE s.workspace_id = m.workspace_id AND s.mandate_id = m.id), '[]'::json) AS signatures
         FROM app.project_mandate m
         LEFT JOIN app.stored_document d ON d.id = m.source_document_id AND d.workspace_id = m.workspace_id
         WHERE m.project_id = $1 AND m.id = $2`,
        [projectId, mandateId],
      );
      const row = result.rows[0];
      if (!row) throw new LedgerRequestError("Mandat introuvable dans ce chantier.", 404);
      if (row.archivedAt) await requireOwnedWorkspace(client, row.workspaceId);
      if (row.sourceDocumentId) return row;
      const dataDigest = mandateDataSha256(row.mandateData);
      if (dataDigest !== row.contentSha256.trim()) throw new LedgerRequestError("Le contenu du mandat ne correspond plus à son empreinte enregistrée.", 409);
      return row;
    });

    let pdf: Uint8Array;
    if (mandate.sourceDocumentId) {
      if (!mandate.objectKey || !mandate.sha256) throw new PrivateDocumentError("Le PDF importé est introuvable.", 404);
      pdf = await readPrivateDocument(mandate.objectKey);
      if (createHash("sha256").update(pdf).digest("hex") !== mandate.sha256.trim()) {
        throw new PrivateDocumentError("L’intégrité du PDF importé ne peut pas être vérifiée.", 503);
      }
    } else {
      const signatureVisuals = [];
      for (const signature of mandate.signatures as Array<MandatePdfData["signatures"][number] & { signatureObjectKey?: string; signatureMediaType?: string; signatureByteSize?: number; signatureSha256?: string }>) {
        if (!signature.signatureImageDocumentId) continue;
        if (!signature.signatureObjectKey || !signature.signatureSha256 || !Number.isSafeInteger(signature.signatureByteSize) || !signature.signatureMediaType) {
          throw new PrivateDocumentError("La pièce de signature est introuvable.", 404);
        }
        if (signature.signatureByteSize! > MAX_SIGNATURE_IMAGE_BYTES) throw new PrivateDocumentError("L’image de signature dépasse la limite autorisée.", 413);
        const bytes = await readPrivateDocument(signature.signatureObjectKey);
        if (bytes.byteLength !== signature.signatureByteSize || createHash("sha256").update(bytes).digest("hex") !== signature.signatureSha256.trim()) {
          throw new PrivateDocumentError("L’intégrité de l’image de signature ne peut pas être vérifiée.", 503);
        }
        if (detectDocumentMediaType(bytes) !== signature.signatureMediaType) throw new PrivateDocumentError("Le type de l’image de signature ne correspond pas à son contenu.", 415);
        signatureVisuals.push({ partyRole: signature.partyRole, bytes, mediaType: signature.signatureMediaType as SignatureImageMediaType });
      }
      pdf = await renderMandatePdf(mandate, signatureVisuals);
    }
    const filename = mandate.originalFilename ?? `mandat-${mandateId.slice(0, 8)}.pdf`;
    const disposition = new URL(request.url).searchParams.get("inline") === "1" ? "inline" : "attachment";
    return new Response(new Uint8Array(pdf), {
      headers: {
        "Cache-Control": "private, no-store",
        "Content-Disposition": contentDisposition(disposition, filename),
        "Content-Length": String(pdf.byteLength),
        "Content-Type": "application/pdf",
        "X-Content-Type-Options": "nosniff",
      },
    });
  } catch (error) {
    if (error instanceof LedgerRequestError || error instanceof RequestAuthorizationError || error instanceof PrivateDocumentError) return json({ error: error.message }, error.status);
    if (error instanceof AccessConfigurationError) return json({ error: "Authentication is not configured." }, 503);
    logFailure("Mandate PDF generation failed.", error);
    return json({ error: "Le PDF du mandat est indisponible." }, 503);
  }
}

function json(value: unknown, status: number) {
  return Response.json(value, { status, headers: { "Cache-Control": "private, no-store" } });
}
