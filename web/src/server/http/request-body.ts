import "server-only";

const MULTIPART_OVERHEAD_BYTES = 128 * 1024;

export class RequestBodyError extends Error {
  constructor(message: string, readonly status: 400 | 413 = 400) {
    super(message);
    this.name = "RequestBodyError";
  }
}

export async function readUtf8Body(request: Request, maxBytes: number): Promise<string> {
  const bytes = await readBytesBody(request, maxBytes);
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    throw new RequestBodyError("Le corps doit être encodé en UTF-8.");
  }
}

/** Reads a multipart form that carries one file of at most `maxFileBytes`. */
export async function readFormBody(request: Request, maxFileBytes: number): Promise<FormData> {
  const tooLarge = `Le fichier dépasse la limite de ${maxFileBytes / 1024 / 1024} Mio.`;
  const bytes = await readBytesBody(request, maxFileBytes + MULTIPART_OVERHEAD_BYTES, tooLarge);
  try {
    return await new Response(bytes, { headers: { "Content-Type": request.headers.get("content-type") ?? "" } }).formData();
  } catch {
    throw new RequestBodyError("Le formulaire envoyé est invalide ou incomplet. Réessayez.");
  }
}

export async function readBytesBody(request: Request, maxBytes: number, tooLarge = "Requête trop volumineuse."): Promise<Uint8Array<ArrayBuffer>> {
  const declaredLength = request.headers.get("content-length");
  if (Number(declaredLength ?? 0) > maxBytes) throw new RequestBodyError(tooLarge, 413);

  const chunks: Uint8Array[] = [];
  let size = 0;
  if (request.body) {
    const reader = request.body.getReader();
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        size += value.byteLength;
        if (size > maxBytes) {
          await reader.cancel();
          throw new RequestBodyError(tooLarge, 413);
        }
        chunks.push(value);
      }
    } finally {
      reader.releaseLock();
    }
  }
  // Next passes on only the start of a body over its own limit, without an error.
  if (declaredLength !== null && size !== Number(declaredLength)) {
    throw new RequestBodyError("L’envoi est arrivé incomplet et n’a pas été enregistré. Réessayez.");
  }

  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return bytes;
}
