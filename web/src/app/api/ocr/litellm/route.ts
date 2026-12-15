import { AccessConfigurationError } from "@/server/auth/cloudflare-access";
import { RequestAuthorizationError, withAuthenticatedActor } from "@/server/auth/authenticated-actor";
import { isUuid, LedgerRequestError, requireOwnedWorkspace } from "@/server/ledger/repository";

export const runtime = "nodejs";
export const maxDuration = 90;

const MAX_BODY_BYTES = 11 * 1024 * 1024;
const MAX_PAGES = 20;
const MAX_IMAGE_BYTES = 8 * 1024 * 1024;
const IMAGE_PATTERN = /^data:image\/(?:jpeg|png|webp);base64,([A-Za-z0-9+/]*={0,2})$/;

class LiteLlmRequestError extends Error {
  constructor(message: string, readonly status: 413 | 503) {
    super(message);
    this.name = "LiteLlmRequestError";
  }
}

export async function POST(request: Request) {
  try {
    const length = Number(request.headers.get("content-length") ?? 0);
    if (length > MAX_BODY_BYTES) throw new LiteLlmRequestError("Les pages converties dépassent la limite autorisée.", 413);
    const rawBody = await readBoundedBody(request, MAX_BODY_BYTES);
    let body: { workspaceId?: unknown; pages?: unknown };
    try { body = JSON.parse(new TextDecoder().decode(rawBody)) as { workspaceId?: unknown; pages?: unknown }; }
    catch { throw new LedgerRequestError("Corps de requête JSON invalide.", 400); }
    if (!isUuid(body.workspaceId)) throw new LedgerRequestError("Espace de travail invalide.", 422);
    if (!Array.isArray(body.pages) || body.pages.length < 1 || body.pages.length > MAX_PAGES) {
      throw new LedgerRequestError(`Fournissez entre 1 et ${MAX_PAGES} pages.`, 422);
    }
    const pages = validatePages(body.pages);
    await withAuthenticatedActor(request, async (client) => {
      await requireOwnedWorkspace(client, body.workspaceId);
    });
    const config = liteLlmConfig();
    if (!config) throw new LiteLlmRequestError("L’analyse distante n’est pas configurée. Contactez l’administrateur.", 503);
    const result = await callLiteLlm(config, pages);
    return Response.json(result, { headers: { "Cache-Control": "private, no-store" } });
  } catch (error) {
    if (error instanceof LiteLlmRequestError) return jsonError(error.message, error.status);
    if (error instanceof LedgerRequestError) return jsonError(error.message, error.status);
    if (error instanceof RequestAuthorizationError) return jsonError(error.message, error.status);
    if (error instanceof AccessConfigurationError) return jsonError("Authentication is not configured.", 503);
    return jsonError("L’analyse LiteLLM a échoué. Vérifiez la configuration ou réessayez.", 502);
  }
}

function liteLlmConfig() {
  const baseUrl = process.env.LITELLM_BASE_URL?.trim().replace(/\/+$/, "");
  const apiKey = process.env.LITELLM_API_KEY?.trim();
  const model = process.env.LITELLM_VISION_MODEL?.trim();
  if (!baseUrl || !apiKey || !model) return null;
  let url: URL;
  try { url = new URL(baseUrl); } catch { return null; }
  if (url.protocol !== "https:" && !(url.protocol === "http:" && ["localhost", "127.0.0.1", "::1"].includes(url.hostname))) return null;
  if (url.search || url.hash) return null;
  const apiUrl = new URL(url);
  const apiBasePath = url.pathname.replace(/\/$/, "");
  apiUrl.pathname = `${apiBasePath.endsWith("/v1") ? apiBasePath : `${apiBasePath}/v1`}/chat/completions`;
  return { endpoint: apiUrl.toString(), apiKey, model };
}

function validatePages(values: unknown[]) {
  let total = 0;
  return values.map((value) => {
    if (typeof value !== "string") throw new LedgerRequestError("Image de page invalide.", 422);
    const match = value.match(IMAGE_PATTERN);
    if (!match) throw new LedgerRequestError("Format d’image invalide.", 422);
    const bytes = Math.floor(match[1].length * 3 / 4);
    if (!bytes || bytes > MAX_IMAGE_BYTES) throw new LiteLlmRequestError("Une image dépasse la limite de 8 Mio.", 413);
    total += bytes;
    return value;
  }).filter((value) => {
    if (total > MAX_IMAGE_BYTES) throw new LiteLlmRequestError("Les images dépassent la limite de 8 Mio.", 413);
    return Boolean(value);
  });
}

async function readBoundedBody(request: Request, limit: number) {
  if (!request.body) throw new LedgerRequestError("Corps de requête manquant.", 400);
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > limit) {
        await reader.cancel();
        throw new LiteLlmRequestError("Les pages converties dépassent la limite autorisée.", 413);
      }
      chunks.push(value);
    }
  } finally { reader.releaseLock(); }
  const result = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) { result.set(chunk, offset); offset += chunk.byteLength; }
  return result;
}

async function callLiteLlm(config: { endpoint: string; apiKey: string; model: string }, pages: string[]) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 75_000);
  try {
    const response = await fetch(config.endpoint, {
      method: "POST", signal: controller.signal,
      headers: { Authorization: `Bearer ${config.apiKey}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        model: config.model, temperature: 0, response_format: { type: "json_object" },
        messages: [
          { role: "system", content: "Tu lis des factures françaises à partir des images fournies. Retourne uniquement un JSON avec pages (tableau de texte reconnu, un élément par image), supplierName, invoiceNumber, invoiceDate (YYYY-MM-DD ou chaîne vide), totalCents (entier en centimes ou null), lines (tableau d’objets {description,lineTotalCents,sourcePage}). N’invente jamais une valeur illisible ou absente : utilise chaîne vide, null ou omets la ligne. Les lignes sont des produits ou prestations, sans sous-total, taxe ou total général." },
          { role: "user", content: [
            { type: "text", text: `Analyse ces ${pages.length} page(s), dans l’ordre. sourcePage commence à 1.` },
            ...pages.map((image_url) => ({ type: "image_url", image_url: { url: image_url, detail: "high" } })),
          ] },
        ],
      }),
    });
    if (!response.ok) throw new Error("LiteLLM response error");
    const responseBody = await response.json() as { choices?: Array<{ message?: { content?: unknown } }> };
    const content = responseBody.choices?.[0]?.message?.content;
    const parsed = typeof content === "string" ? JSON.parse(content) as Record<string, unknown> : null;
    if (!parsed || typeof parsed !== "object") throw new Error("LiteLLM response invalid");
    return normalizeResult(parsed, pages.length);
  } finally { clearTimeout(timeout); }
}

function normalizeResult(value: Record<string, unknown>, pageCount: number) {
  const pageTexts = Array.isArray(value.pages)
    ? value.pages.slice(0, pageCount).map((text) => typeof text === "string" ? text.slice(0, 20_000) : "")
    : typeof value.recognizedText === "string"
      ? value.recognizedText.split(/\n?--- PAGE \d+ ---\n?/).filter(Boolean).slice(0, pageCount).map((text) => text.slice(0, 20_000))
      : [];
  while (pageTexts.length < pageCount) pageTexts.push("");
  const recognizedText = pageTexts.map((text, index) => `--- PAGE ${index + 1} ---\n${text}`).join("\n\n").slice(0, 120_000);
  const pages = Array.from({ length: pageCount }, (_, index) => {
    return { page: index + 1, text: pageTexts[index], confidence: null, source: "litellm" as const };
  });
  const rawLines = Array.isArray(value.lines) ? value.lines.slice(0, 200) : [];
  const lines = rawLines.flatMap((line) => {
    if (!line || typeof line !== "object") return [];
    const item = line as Record<string, unknown>;
    if (typeof item.description !== "string" || !item.description.trim()
      || !Number.isSafeInteger(item.lineTotalCents) || Number(item.lineTotalCents) <= 0) return [];
    if (!Number.isSafeInteger(item.sourcePage) || Number(item.sourcePage) < 1 || Number(item.sourcePage) > pageCount) return [];
    const sourcePage = Number(item.sourcePage);
    return [{ description: item.description.trim().slice(0, 500), lineTotalCents: Number(item.lineTotalCents), sourcePage, confidence: null, source: "litellm" as const }];
  });
  const total = value.totalCents;
  return {
    engine: "litellm" as const,
    engineVersion: process.env.LITELLM_VISION_MODEL?.trim() || "LiteLLM vision model",
    pages, recognizedText, lines,
    supplierName: typeof value.supplierName === "string" ? value.supplierName.trim().slice(0, 300) : "",
    invoiceNumber: typeof value.invoiceNumber === "string" ? value.invoiceNumber.trim().slice(0, 120) : "",
    invoiceDate: typeof value.invoiceDate === "string" && validIsoDate(value.invoiceDate) ? value.invoiceDate : "",
    totalCents: Number.isSafeInteger(total) && Number(total) > 0 ? Number(total) : null,
  };
}

function validIsoDate(value: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00.000Z`);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

function jsonError(error: string, status: number) {
  return Response.json({ error }, { status, headers: { "Cache-Control": "private, no-store" } });
}
