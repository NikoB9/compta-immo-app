import { createHash, randomUUID } from "node:crypto";
import { AccessConfigurationError } from "@/server/auth/cloudflare-access";
import { RequestAuthorizationError, withAuthenticatedActor } from "@/server/auth/authenticated-actor";
import { detectDocumentMediaType, makeDocumentObjectKey, PrivateDocumentError, readPrivateDocument, removePrivateDocument, sanitizeDocumentFilename, writePrivateDocument } from "@/server/documents/private-store";
import { readBytesBody, readUtf8Body, RequestBodyError } from "@/server/http/request-body";
import { appendAuditEvent, isUuid, LedgerRequestError } from "@/server/ledger/repository";
import { validateSignatureImage } from "@/server/mandate-signature-image";

export const runtime = "nodejs";
const MAX_BODY_BYTES = 8 * 1024;
const MAX_SIGNATURE_IMAGE_BYTES = 5 * 1024 * 1024;
const MAX_MULTIPART_BODY_BYTES = MAX_SIGNATURE_IMAGE_BYTES + 32 * 1024;
const CONSENT = "Je confirme avoir lu ce mandat, en accepter les conditions et le signer électroniquement.";
type RouteContext = { params: Promise<{ projectId: string; mandateId: string }> };

export async function POST(request: Request, { params }: RouteContext) {
  let objectKey: string | undefined;
  let fileWritten = false;
  let databaseCommitted = false;
  try {
    const { projectId, mandateId } = await params;
    if (!isUuid(projectId) || !isUuid(mandateId)) throw new LedgerRequestError("Mandat introuvable.", 404);
    const { body, signatureImage } = await readSignRequest(request);
    const useSavedSignature = body.useSavedSignature === true;
    if (body.consent !== true || (body.partyRole !== "mandant" && body.partyRole !== "mandataire")
      || typeof body.signerName !== "string" || !body.signerName.trim() || body.signerName.length > 200
      || (body.useSavedSignature !== undefined && typeof body.useSavedSignature !== "boolean")
      || (body.signatureImageDocumentId !== null && body.signatureImageDocumentId !== undefined && !isUuid(body.signatureImageDocumentId))
      || (signatureImage && body.signatureImageDocumentId)
      || (useSavedSignature && (signatureImage || body.signatureImageDocumentId))) {
      throw new LedgerRequestError("La confirmation ou les informations de signature sont invalides.", 422);
    }
    const partyRole = body.partyRole as "mandant" | "mandataire";
    const signerName = (body.signerName as string).trim();
    const signatureImageDocumentId = typeof body.signatureImageDocumentId === "string" ? body.signatureImageDocumentId : null;
    const result = await withAuthenticatedActor(request, async (client, identity, actorId) => {
      const query = await client.query<{
        id: string; workspace_id: string; project_id: string; title: string; content_sha256: string;
        mandate_data: { parties?: Record<string, { email?: string; name?: string }>; effectiveOn?: string; expiresOn?: string };
      }>(
        `SELECT id, workspace_id, project_id, title, content_sha256, mandate_data
         FROM app.project_mandate WHERE id = $1 AND project_id = $2 AND archived_at IS NULL
         FOR UPDATE`, [mandateId, projectId],
      );
      const mandate = query.rows[0];
      if (!mandate) throw new LedgerRequestError("Mandat introuvable.", 404);
      const state = await client.query<{ lifecycle_status: string }>("SELECT lifecycle_status FROM app.project_mandate WHERE id = $1", [mandateId]);
      if (state.rows[0]?.lifecycle_status !== "ready_to_sign") throw new LedgerRequestError("Ce brouillon n’est pas encore prêt à signer.", 409);
      const today = new Date().toISOString().slice(0, 10);
      if (!mandate.mandate_data.effectiveOn || !mandate.mandate_data.expiresOn
        || today < mandate.mandate_data.effectiveOn || today > mandate.mandate_data.expiresOn) {
        throw new LedgerRequestError("Le mandat n’est pas dans sa période de validité.", 422);
      }
      const party = mandate.mandate_data.parties?.[partyRole];
      if (!party?.email || party.email.toLowerCase() !== identity.email.toLowerCase()) {
        throw new RequestAuthorizationError("Le compte authentifié ne correspond pas à l’e-mail de cette partie.", 403);
      }
      let attachedImageId = signatureImageDocumentId;
      let imageToAttach = signatureImage;
      if (useSavedSignature) {
        await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [actorId]);
        const saved = await client.query<{
          object_key: string; media_type: "image/jpeg" | "image/png" | "image/webp"; byte_size: string; sha256: string;
        }>(
          `SELECT object_key, media_type, byte_size::text, sha256
           FROM app.user_signature_asset WHERE user_id = $1`, [actorId],
        );
        const asset = saved.rows[0];
        if (!asset) throw new LedgerRequestError("Aucune signature personnelle n’est enregistrée dans votre profil.", 422);
        const bytes = await readPrivateDocument(asset.object_key);
        const actualHash = createHash("sha256").update(bytes).digest("hex");
        const detectedType = detectDocumentMediaType(bytes);
        if (bytes.byteLength !== Number(asset.byte_size) || actualHash !== asset.sha256.trim() || detectedType !== asset.media_type) {
          throw new PrivateDocumentError("L’image enregistrée est incomplète ou son intégrité est compromise.", 503);
        }
        await validateSignatureImage(bytes, asset.media_type);
        imageToAttach = { bytes, mediaType: asset.media_type, filename: `signature-profil${asset.media_type === "image/jpeg" ? ".jpg" : asset.media_type === "image/png" ? ".png" : ".webp"}` };
      }
      if (imageToAttach) {
        attachedImageId = randomUUID();
        objectKey = makeDocumentObjectKey(mandate.workspace_id, attachedImageId);
        await writePrivateDocument(objectKey, imageToAttach.bytes);
        fileWritten = true;
        const sha256 = createHash("sha256").update(imageToAttach.bytes).digest("hex");
        await client.query(
          `INSERT INTO app.stored_document (
            id, workspace_id, object_key, original_filename, media_type, byte_size, sha256, uploaded_by
          ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
          [attachedImageId, mandate.workspace_id, objectKey, imageToAttach.filename, imageToAttach.mediaType,
            imageToAttach.bytes.byteLength, sha256, actorId],
        );
      }
      if (attachedImageId && !imageToAttach) {
        const linked = await client.query(
          `SELECT 1 FROM app.project_document WHERE project_id = $1 AND workspace_id = $2 AND document_id = $3`,
          [projectId, mandate.workspace_id, attachedImageId],
        );
        if (!linked.rows[0]) throw new LedgerRequestError("L’image de signature doit d’abord être ajoutée aux documents de ce chantier.", 422);
      }
      const inserted = await client.query(
        `INSERT INTO app.project_mandate_signature
          (workspace_id, project_id, mandate_id, party_role, signer_user_id, signer_email, signer_name,
           consent_text, content_sha256, signature_image_document_id)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
         RETURNING id, party_role AS "partyRole", signer_email AS "signerEmail", signer_name AS "signerName",
                   consent_text AS "consentText", content_sha256 AS "contentSha256",
                   signature_image_document_id AS "signatureImageDocumentId", signed_at AS "signedAt"`,
        [mandate.workspace_id, projectId, mandateId, partyRole, actorId, identity.email.toLowerCase(), signerName, CONSENT, mandate.content_sha256, attachedImageId],
      );
      await appendAuditEvent(client, mandate.workspace_id, actorId, "project_mandate_signed", mandateId, {
        partyRole, signerEmail: identity.email.toLowerCase(), contentSha256: mandate.content_sha256,
        signatureImageDocumentId: attachedImageId,
        signatureImageSource: useSavedSignature ? "profile" : signatureImage ? "upload" : attachedImageId ? "project_document" : null,
      }, "project_mandate");
      return inserted.rows[0];
    });
    databaseCommitted = true;
    return json(result, 201);
  } catch (error) {
    if (objectKey && fileWritten && !databaseCommitted) {
      try { await removePrivateDocument(objectKey); }
      catch { console.error("Unable to remove an unlinked mandate signature image."); }
    }
    return errorResponse(error);
  }
}

async function readSignRequest(request: Request) {
  const contentType = request.headers.get("content-type") ?? "";
  if (contentType.toLowerCase().startsWith("multipart/form-data")) {
    const contentLength = Number(request.headers.get("content-length"));
    if (Number.isFinite(contentLength) && contentLength > MAX_MULTIPART_BODY_BYTES) {
      throw new PrivateDocumentError("L’image de signature dépasse la limite de 5 Mio.", 413);
    }
    const multipartBytes = await readBytesBody(request, MAX_MULTIPART_BODY_BYTES);
    const formBody = new ArrayBuffer(multipartBytes.byteLength);
    new Uint8Array(formBody).set(multipartBytes);
    let form: FormData;
    try {
      form = await new Request(request.url, {
        method: "POST",
        headers: { "Content-Type": contentType },
        body: formBody,
      }).formData();
    }
    catch { throw new LedgerRequestError("Formulaire de signature invalide.", 400); }
    const body: Record<string, unknown> = {
      partyRole: form.get("partyRole"),
      signerName: form.get("signerName"),
      consent: form.get("consent") === "true",
    };
    const savedSignature = form.get("useSavedSignature");
    if (savedSignature !== null && savedSignature !== "") {
      if (savedSignature !== "true" && savedSignature !== "false") throw new LedgerRequestError("Option de signature enregistrée invalide.", 422);
      body.useSavedSignature = savedSignature === "true";
    }
    const image = form.get("signatureImage");
    if (image === null || image === "") return { body, signatureImage: null };
    if (!(image instanceof File) || image.size <= 0 || image.size > MAX_SIGNATURE_IMAGE_BYTES) {
      throw new PrivateDocumentError("Choisissez une image de signature de 5 Mio maximum.", image instanceof File && image.size > MAX_SIGNATURE_IMAGE_BYTES ? 413 : 400);
    }
    const bytes = new Uint8Array(await image.arrayBuffer());
    const mediaType = detectDocumentMediaType(bytes);
    if (mediaType !== "image/jpeg" && mediaType !== "image/png" && mediaType !== "image/webp") {
      throw new PrivateDocumentError("L’image de signature doit être au format JPEG, PNG ou WebP.", 415);
    }
    await validateSignatureImage(bytes, mediaType);
    return { body, signatureImage: { bytes, mediaType, filename: sanitizeDocumentFilename(image.name) } };
  }
  return { body: await readJson(request), signatureImage: null };
}

async function readJson(request: Request) {
  const text = await readUtf8Body(request, MAX_BODY_BYTES);
  try { const value: unknown = JSON.parse(text); if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error(); return value as Record<string, unknown>; }
  catch { throw new LedgerRequestError("Corps JSON invalide.", 400); }
}
function json(value: unknown, status = 200) { return Response.json(value, { status, headers: { "Cache-Control": "private, no-store" } }); }
function errorResponse(error: unknown) {
  if (error instanceof RequestBodyError || error instanceof LedgerRequestError || error instanceof RequestAuthorizationError) return json({ error: error.message }, error.status);
  if (error instanceof PrivateDocumentError) return json({ error: error.message }, error.status);
  if (error instanceof AccessConfigurationError) return json({ error: "Authentication is not configured." }, 503);
  console.error("Mandate signature request failed.");
  return json({ error: "La signature du mandat n’a pas pu être enregistrée. Vérifiez que la partie n’a pas déjà signé." }, 503);
}
