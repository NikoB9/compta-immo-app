import "server-only";

import type { PoolClient } from "pg";
import { mandateDataSha256, renderMandatePdf, type MandatePdfData, type SignatureVisual } from "@/server/mandate-pdf";
import { readStoredDocument, type StoredDocument } from "./stored-document";
import { OneDriveError } from "./microsoft";

type Mandate = MandatePdfData & { signatures: Array<MandatePdfData["signatures"][number] & { image: (StoredDocument & { mediaType: SignatureVisual["mediaType"] }) | null }> };

export async function readSignedMandate(client: PoolClient, workspaceId: string, mandateId: string): Promise<Mandate> {
  const found = await client.query<Mandate>(
    `SELECT m.title, m.created_at::text AS "createdAt", m.content_sha256 AS "contentSha256", m.mandate_data AS "mandateData",
            (SELECT json_agg(json_build_object(
               'partyRole', s.party_role, 'signerEmail', s.signer_email, 'signerName', s.signer_name, 'consentText', s.consent_text, 'signedAt', s.signed_at,
               'signatureImageDocumentId', s.signature_image_document_id,
               'image', CASE WHEN d.id IS NOT NULL THEN json_build_object('objectKey', d.object_key, 'byteSize', d.byte_size, 'sha256', d.sha256, 'mediaType', d.media_type) END
             ) ORDER BY s.signed_at)
             FROM app.project_mandate_signature s
             LEFT JOIN app.stored_document d ON d.workspace_id = s.workspace_id AND d.id = s.signature_image_document_id
             WHERE s.mandate_id = m.id) AS signatures
     FROM app.project_mandate m WHERE m.workspace_id = $1 AND m.id = $2`, [workspaceId, mandateId],
  );
  const mandate = found.rows[0];
  if (!mandate || mandateDataSha256(mandate.mandateData) !== mandate.contentSha256.trim()) {
    throw new OneDriveError("Le contenu du mandat ne correspond plus à ce qui a été signé.", "file");
  }
  return mandate;
}

export async function renderSignedMandate(mandate: Mandate): Promise<Uint8Array> {
  const visuals: SignatureVisual[] = [];
  for (const { partyRole, image } of mandate.signatures) {
    if (image) visuals.push({ partyRole, mediaType: image.mediaType, bytes: await readStoredDocument(image) });
  }
  return renderMandatePdf(mandate, visuals).catch(() => { throw new OneDriveError("Le PDF du mandat n’a pas pu être préparé.", "file"); });
}
