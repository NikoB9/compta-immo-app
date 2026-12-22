/** An answer that the endpoint refused, with everything it said about it. */
export class RequestError extends Error {
  constructor(message: string, readonly body: Record<string, unknown>) {
    super(message);
    this.name = "RequestError";
  }
}

/** Turns the JSON answer of an endpoint into its result, and its `error` message into an exception. */
async function answer<T>(response: Response): Promise<T> {
  const result = await response.json().catch(() => {
    throw new Error(`Le site a renvoyé une page au lieu d’une réponse (code ${response.status}). Rechargez la page, puis réessayez.`);
  });
  if (!response.ok) throw new RequestError(result.error || "La requête n’a pas abouti.", result);
  return result as T;
}

/** Calls a JSON endpoint and turns its `error` message into an exception. */
export async function requestJson<T>(url: string, method = "GET", body?: unknown, signal?: AbortSignal): Promise<T> {
  const multipart = body instanceof FormData;
  return answer<T>(await fetch(url, {
    method,
    headers: body === undefined || multipart ? undefined : { "Content-Type": "application/json" },
    body: body === undefined ? undefined : multipart ? body : JSON.stringify(body),
    cache: "no-store",
    signal,
  }));
}

/** The files a document upload takes. */
export const DOCUMENT_TYPES = "application/pdf,image/jpeg,image/png,image/webp";

/** Stores a file among the private documents of the workspace. `headers` attach it to a project or an entry. */
export async function uploadDocument(file: File, workspaceId: string, headers: Record<string, string>) {
  return answer<{ id: string; originalFilename: string }>(await fetch("/api/documents", {
    method: "POST",
    headers: {
      "Content-Type": file.type || "application/octet-stream",
      "x-workspace-id": workspaceId,
      "x-document-filename": encodeURIComponent(file.name),
      ...headers,
    },
    body: file,
    cache: "no-store",
  }));
}

export function centsInput(value: number | null) {
  return value === null ? "" : `${Math.floor(value / 100)},${String(value % 100).padStart(2, "0")}`;
}
