import "server-only";

import { createHash, randomUUID } from "node:crypto";
import type { PoolClient } from "pg";
import { AccessConfigurationError } from "@/server/auth/cloudflare-access";
import { RequestAuthorizationError, withAuthenticatedActor } from "@/server/auth/authenticated-actor";
import { withDocumentWriter } from "@/server/documents/document-writer";
import { detectDocumentMediaType, makeProfileSignatureObjectKey, PrivateDocumentError, readPrivateDocument, removePrivateDocument } from "@/server/documents/private-store";
import { validateSignatureImage } from "@/server/mandate-signature-image";
import { logFailure } from "@/server/http/log-failure";
import { readFormBody, RequestBodyError } from "@/server/http/request-body";
import { LedgerRequestError } from "@/server/ledger/repository";

const MAX_SIGNATURE_IMAGE_BYTES = 5 * 1024 * 1024;

/**
 * Whose signature image a request handles: the caller's own, or that of a person whose arrival an administrator
 * prepares. It throws when the caller may not, and records the change when `write` is set.
 */
export type SignatureOwner = (client: PoolClient, actorId: string, write: boolean) => Promise<string>;

export async function signatureState(client: PoolClient, userId: string) {
  const result = await client.query<{ updated_at: string }>("SELECT updated_at::text FROM app.user_signature_asset WHERE user_id = $1", [userId]);
  return { available: Boolean(result.rows[0]), updatedAt: result.rows[0]?.updated_at ?? null };
}

export async function readSignature(request: Request, owner: SignatureOwner) {
  try {
    const result = await withAuthenticatedActor(request, async (client, _identity, actorId) => {
      const userId = await owner(client, actorId, false);
      await lockSignatureAsset(client, userId);
      const found = await client.query<{
        object_key: string; media_type: "image/jpeg" | "image/png" | "image/webp"; byte_size: string; sha256: string;
      }>(
        `SELECT object_key, media_type, byte_size::text, sha256
         FROM app.user_signature_asset WHERE user_id = $1`, [userId],
      );
      const asset = found.rows[0];
      if (!asset) return null;
      const bytes = await readPrivateDocument(asset.object_key);
      const actualHash = createHash("sha256").update(bytes).digest("hex");
      if (bytes.byteLength !== Number(asset.byte_size) || actualHash !== asset.sha256.trim()) {
        throw new PrivateDocumentError("L’image enregistrée est incomplète ou son intégrité est compromise.", 503);
      }
      return { mediaType: asset.media_type, bytes };
    });
    if (!result) throw new PrivateDocumentError("Aucune signature enregistrée sur ce profil.", 404);
    return new Response(new Uint8Array(result.bytes), {
      headers: {
        "Cache-Control": "private, no-store",
        "Content-Length": String(result.bytes.byteLength),
        "Content-Security-Policy": "default-src 'none'; sandbox; frame-ancestors 'self'",
        "Content-Type": result.mediaType,
        "Cross-Origin-Resource-Policy": "same-origin",
        "X-Content-Type-Options": "nosniff",
      },
    });
  } catch (error) { return errorResponse(error); }
}

export async function saveSignature(request: Request, owner: SignatureOwner) {
  try {
    const file = await readSignatureFile(request);
    const signatureId = randomUUID();
    const sha256 = createHash("sha256").update(file.bytes).digest("hex");
    const result = await withDocumentWriter(request, async (client, _identity, actorId, writeDocument) => {
      const userId = await owner(client, actorId, true);
      await lockSignatureAsset(client, userId);
      const previous = await client.query<{ object_key: string }>(
        "SELECT object_key FROM app.user_signature_asset WHERE user_id = $1 FOR UPDATE", [userId],
      );
      const objectKey = makeProfileSignatureObjectKey(userId, signatureId);
      await writeDocument(objectKey, file.bytes);
      const saved = await client.query<{ updated_at: string }>(
        `INSERT INTO app.user_signature_asset (user_id, object_key, media_type, byte_size, sha256, updated_at)
         VALUES ($1, $2, $3, $4, $5, now())
         ON CONFLICT (user_id) DO UPDATE SET object_key = EXCLUDED.object_key,
           media_type = EXCLUDED.media_type, byte_size = EXCLUDED.byte_size,
           sha256 = EXCLUDED.sha256, updated_at = now()
         RETURNING updated_at::text`,
        [userId, objectKey, file.mediaType, file.bytes.byteLength, sha256],
      );
      return { available: true, updatedAt: saved.rows[0].updated_at, previousObjectKey: previous.rows[0]?.object_key ?? null };
    });
    if (result.previousObjectKey) {
      try { await removePrivateDocument(result.previousObjectKey); }
      catch (error) { logFailure("Unable to remove the replaced profile signature image.", error); }
    }
    return json({ available: result.available, updatedAt: result.updatedAt });
  } catch (error) {
    return errorResponse(error);
  }
}

export async function deleteSignature(request: Request, owner: SignatureOwner) {
  try {
    const result = await withAuthenticatedActor(request, async (client, _identity, actorId) => {
      const userId = await owner(client, actorId, true);
      await lockSignatureAsset(client, userId);
      const existing = await client.query<{ object_key: string }>(
        "SELECT object_key FROM app.user_signature_asset WHERE user_id = $1 FOR UPDATE", [userId],
      );
      await client.query("DELETE FROM app.user_signature_asset WHERE user_id = $1", [userId]);
      return { objectKey: existing.rows[0]?.object_key ?? null };
    });
    if (result.objectKey) {
      try { await removePrivateDocument(result.objectKey); }
      catch (error) { logFailure("Unable to remove a deleted profile signature image.", error); }
    }
    return json({ available: false });
  } catch (error) { return errorResponse(error); }
}

async function readSignatureFile(request: Request) {
  const contentType = request.headers.get("content-type") ?? "";
  if (!contentType.toLowerCase().startsWith("multipart/form-data")) {
    throw new PrivateDocumentError("Envoyez une image de signature.", 415);
  }
  const form = await readFormBody(request, MAX_SIGNATURE_IMAGE_BYTES);
  const file = form.get("signatureImage");
  if (!(file instanceof File) || file.size <= 0 || file.size > MAX_SIGNATURE_IMAGE_BYTES) {
    throw new PrivateDocumentError("Choisissez une image de signature de 5 Mio maximum.", file instanceof File && file.size > MAX_SIGNATURE_IMAGE_BYTES ? 413 : 400);
  }
  const bytes = new Uint8Array(await file.arrayBuffer());
  const mediaType = detectDocumentMediaType(bytes);
  if (mediaType !== "image/jpeg" && mediaType !== "image/png" && mediaType !== "image/webp") {
    throw new PrivateDocumentError("L’image de signature doit être au format JPEG, PNG ou WebP.", 415);
  }
  await validateSignatureImage(bytes, mediaType);
  return { bytes, mediaType };
}

async function lockSignatureAsset(client: PoolClient, userId: string) {
  await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [userId]);
}

function errorResponse(error: unknown) {
  if (error instanceof RequestBodyError || error instanceof LedgerRequestError || error instanceof PrivateDocumentError) {
    return json({ error: error.message }, error.status);
  }
  if (error instanceof RequestAuthorizationError) return json({ error: error.message }, error.status);
  if (error instanceof AccessConfigurationError) return json({ error: "Authentication is not configured." }, 503);
  logFailure("Profile signature request failed.", error);
  return json({ error: "La signature du profil n’a pas pu être enregistrée." }, 503);
}

function json(value: unknown, status = 200) {
  return Response.json(value, { status, headers: { "Cache-Control": "private, no-store" } });
}
