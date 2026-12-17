/** An answer that the endpoint refused, with everything it said about it. */
export class RequestError extends Error {
  constructor(message: string, readonly body: Record<string, unknown>) {
    super(message);
    this.name = "RequestError";
  }
}

/** Calls a JSON endpoint and turns its `error` message into an exception. */
export async function requestJson<T>(url: string, method = "GET", body?: unknown, signal?: AbortSignal): Promise<T> {
  const multipart = body instanceof FormData;
  const response = await fetch(url, {
    method,
    headers: body === undefined || multipart ? undefined : { "Content-Type": "application/json" },
    body: body === undefined ? undefined : multipart ? body : JSON.stringify(body),
    cache: "no-store",
    signal,
  });
  const result = await response.json().catch(() => {
    throw new Error(`Le site a renvoyé une page au lieu d’une réponse (code ${response.status}). Rechargez la page, puis réessayez.`);
  });
  if (!response.ok) throw new RequestError(result.error || "La requête n’a pas abouti.", result);
  return result as T;
}

export function centsInput(value: number | null) {
  return value === null ? "" : `${Math.floor(value / 100)},${String(value % 100).padStart(2, "0")}`;
}
