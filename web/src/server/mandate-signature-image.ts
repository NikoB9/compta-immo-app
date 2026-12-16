import "server-only";

import sharp from "sharp";
import { detectDocumentMediaType, PrivateDocumentError } from "@/server/documents/private-store";

export const MAX_SIGNATURE_IMAGE_BYTES = 5 * 1024 * 1024;
export const MAX_SIGNATURE_IMAGE_PIXELS = 16_000_000;
export const MAX_SIGNATURE_PNG_BYTES = 5 * 1024 * 1024;
export const SIGNATURE_IMAGE_WIDTH = 1400;
export const SIGNATURE_IMAGE_HEIGHT = 600;

export type SignatureImageMediaType = "image/jpeg" | "image/png" | "image/webp";

export async function validateSignatureImage(bytes: Uint8Array, mediaType: string): Promise<SignatureImageMediaType> {
  if (!isSignatureImageMediaType(mediaType)) {
    throw new PrivateDocumentError("L’image de signature doit être un JPEG, PNG ou WebP.", 415);
  }
  if (!bytes.byteLength || bytes.byteLength > MAX_SIGNATURE_IMAGE_BYTES) {
    throw new PrivateDocumentError("L’image de signature dépasse la limite de 5 Mio.", 413);
  }
  let detectedType: string;
  try { detectedType = detectDocumentMediaType(bytes); }
  catch { throw new PrivateDocumentError("Le contenu de l’image de signature est invalide.", 415); }
  if (detectedType !== mediaType) {
    throw new PrivateDocumentError("Le type de l’image de signature ne correspond pas à son contenu.", 415);
  }

  try {
    const metadata = await sharp(bytes, { limitInputPixels: MAX_SIGNATURE_IMAGE_PIXELS }).metadata();
    if (!metadata.width || !metadata.height || metadata.width * metadata.height > MAX_SIGNATURE_IMAGE_PIXELS) {
      throw new PrivateDocumentError("L’image de signature dépasse la limite de 16 mégapixels.", 413);
    }
  } catch (error) {
    if (error instanceof PrivateDocumentError) throw error;
    throw new PrivateDocumentError("L’image de signature ne peut pas être décodée.", 415);
  }
  return mediaType;
}

export async function normalizeSignatureImageToPng(bytes: Uint8Array, mediaType: string) {
  await validateSignatureImage(bytes, mediaType);
  let png: Buffer;
  try {
    png = await sharp(bytes, { limitInputPixels: MAX_SIGNATURE_IMAGE_PIXELS })
      .rotate()
      .resize({ width: SIGNATURE_IMAGE_WIDTH, height: SIGNATURE_IMAGE_HEIGHT, fit: "inside", withoutEnlargement: true })
      .png({ compressionLevel: 9, effort: 10 })
      .toBuffer();
  } catch {
    throw new PrivateDocumentError("L’image de signature n’a pas pu être préparée pour le PDF.", 415);
  }
  if (!png.byteLength || png.byteLength > MAX_SIGNATURE_PNG_BYTES) {
    throw new PrivateDocumentError("L’image normalisée dépasse la limite de 5 Mio.", 413);
  }
  return new Uint8Array(png);
}

export function isSignatureImageMediaType(value: string): value is SignatureImageMediaType {
  return value === "image/jpeg" || value === "image/png" || value === "image/webp";
}
