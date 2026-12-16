import { AccessConfigurationError } from "@/server/auth/cloudflare-access";
import { RequestAuthorizationError, withAuthenticatedActor } from "@/server/auth/authenticated-actor";
import { errorResponse, isIsoDate, json } from "@/server/http/json-route";
import { AGENT_FAILURE, resolveAiReader, type AiReader } from "@/server/ocr/ai-reading";
import { readLineDetails } from "../../../../../../packages/domain/src/invoice-lines.js";
import { isUuid, LedgerRequestError, requireOwnedWorkspace } from "@/server/ledger/repository";

export const runtime = "nodejs";
export const maxDuration = 90;

const MAX_BODY_BYTES = 11 * 1024 * 1024;
const MAX_PAGES = 20;
const MAX_IMAGE_BYTES = 8 * 1024 * 1024;
const IMAGE_PATTERN = /^data:image\/(?:jpeg|png|webp);base64,([A-Za-z0-9+/]*={0,2})$/;

class LiteLlmRequestError extends Error {
  constructor(message: string, readonly status: 413 | typeof AGENT_FAILURE | 503) {
    super(message);
    this.name = "LiteLlmRequestError";
  }
}

/** Tells the invoice forms whether the agent can be used, and when. */
export async function GET(request: Request) {
  try {
    const workspaceId = new URL(request.url).searchParams.get("workspaceId");
    const result = await withAuthenticatedActor(request, async (client) => resolveAiReader(client, await requireOwnedWorkspace(client, workspaceId)));
    return json(result.reader ? { available: true, mode: result.reader.mode } : { available: false, mode: "manual" });
  } catch (error) {
    return errorResponse(error, "L’état de l’agent IA est indisponible.");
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
    const config = await withAuthenticatedActor(request, async (client) => resolveAiReader(client, await requireOwnedWorkspace(client, body.workspaceId)));
    if (!config.reader) throw new LiteLlmRequestError(config.reason, 503);
    const result = await callLiteLlm(config.reader, pages);
    return Response.json(result, { headers: { "Cache-Control": "private, no-store" } });
  } catch (error) {
    if (error instanceof LiteLlmRequestError) return jsonError(error.message, error.status);
    if (error instanceof LedgerRequestError) return jsonError(error.message, error.status);
    if (error instanceof RequestAuthorizationError) return jsonError(error.message, error.status);
    if (error instanceof AccessConfigurationError) return jsonError("Authentication is not configured.", 503);
    return jsonError("La lecture par l’agent IA a échoué. Vérifiez la configuration ou réessayez.", AGENT_FAILURE);
  }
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

async function callLiteLlm(config: AiReader, pages: string[]) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 75_000);
  try {
    const response = await fetch(config.endpoint, {
      method: "POST", signal: controller.signal, redirect: "error",
      headers: { Authorization: `Bearer ${config.apiKey}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        model: config.model, response_format: { type: "json_object" },
        messages: [
          { role: "system", content: "Tu lis des factures françaises à partir des images fournies. Retourne uniquement un JSON avec pages (tableau de texte reconnu, un élément par image), supplierName, invoiceNumber, invoiceDate (YYYY-MM-DD ou chaîne vide), totalCents (entier en centimes ou null), lines (tableau d’objets {description,quantity,unit,unitPriceCents,lineTotalCents,amountBasis,taxRatePercent,taxAmountCents,sourcePage}). Pour chaque ligne : quantity est la quantité facturée (nombre, 2.5 par exemple), unit son unité imprimée (m², h, L, pièce…), unitPriceCents le prix unitaire et lineTotalCents le total de la ligne après remise, tous deux en centimes et dans la même base. amountBasis vaut \"before_tax\" si ces montants sont HT, \"after_tax\" s’ils sont TTC, sinon chaîne vide : regarde l’en-tête des colonnes et les totaux. Si la ligne montre les deux bases, prends les montants TTC. taxRatePercent est le taux de TVA de la ligne (20, 10, 5.5…), retrouvé par son code TVA ou par le taux unique de la facture. taxAmountCents est la TVA de la ligne seulement si elle est imprimée. Relève toutes les lignes facturées, y compris main-d’œuvre, livraison et éco-contribution quand elles s’ajoutent au total. N’invente jamais une valeur illisible ou absente : utilise chaîne vide, null ou omets la ligne. Les lignes sont des produits ou prestations, sans sous-total, taxe ou total général." },
          ...(config.instructions ? [{ role: "system", content: `Consignes de l’administrateur, sans changer le format JSON demandé : ${config.instructions}` }] : []),
          { role: "user", content: [
            { type: "text", text: `Analyse ces ${pages.length} page(s), dans l’ordre. sourcePage commence à 1.` },
            ...pages.map((image_url) => ({ type: "image_url", image_url: { url: image_url, detail: "high" } })),
          ] },
        ],
      }),
    });
    if (!response.ok) throw new LiteLlmRequestError(upstreamMessage(response.status) + await upstreamReason(response, config.apiKey), AGENT_FAILURE);
    const responseBody = await response.json() as { choices?: Array<{ message?: { content?: unknown } }> };
    const content = responseBody.choices?.[0]?.message?.content;
    return normalizeResult(parseAnswer(content), pages.length, config.model);
  } catch (error) {
    if (error instanceof LiteLlmRequestError) throw error;
    if (controller.signal.aborted) throw new LiteLlmRequestError("L’agent IA n’a pas répondu en 75 secondes. Réessayez avec moins de pages.", AGENT_FAILURE);
    throw new LiteLlmRequestError("L’agent IA est injoignable. Vérifiez son adresse dans l’administration.", AGENT_FAILURE);
  } finally { clearTimeout(timeout); }
}

function upstreamMessage(status: number) {
  if (status === 401 || status === 403) return "L’agent IA refuse la clé. Vérifiez-la dans l’administration.";
  if (status === 404) return "L’adresse ou le modèle de l’agent IA est introuvable.";
  if (status === 429) return "L’agent IA a atteint sa limite d’utilisation. Réessayez plus tard.";
  if (status === 400 || status === 413 || status === 422) return "L’agent IA refuse la demande. Vérifiez que le modèle accepte les images.";
  return `L’agent IA a répondu par une erreur (${status}).`;
}

/** The gateway's own explanation, which names the refused option or model. */
async function upstreamReason(response: Response, apiKey: string) {
  if (response.status === 401 || response.status === 403) return "";
  const body = await response.json().catch(() => null) as { error?: { message?: unknown } } | null;
  const message = body?.error?.message;
  if (typeof message !== "string" || !message.trim()) return "";
  return ` Motif donné : ${message.replaceAll(apiKey, "…").replace(/\s+/g, " ").trim().slice(0, 300)}`;
}

/** Some models wrap the JSON in a Markdown block despite the requested format. */
function parseAnswer(content: unknown) {
  try {
    const text = String(content).trim().replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, "");
    const value: unknown = JSON.parse(text);
    if (value && typeof value === "object" && !Array.isArray(value)) return value as Record<string, unknown>;
  } catch { /* Reported below with the other unusable answers. */ }
  throw new LiteLlmRequestError("L’agent IA n’a pas renvoyé le format attendu. Essayez un autre modèle.", AGENT_FAILURE);
}

function normalizeResult(value: Record<string, unknown>, pageCount: number, model: string) {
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
    const details = readLineDetails({ ...item, taxRateBasisPoints: typeof item.taxRatePercent === "number" ? item.taxRatePercent * 100 : null });
    return [{ description: item.description.trim().slice(0, 500), lineTotalCents: Number(item.lineTotalCents), ...details, sourcePage, confidence: null, source: "litellm" as const }];
  });
  const total = value.totalCents;
  return {
    engine: "litellm" as const,
    engineVersion: model.slice(0, 120),
    pages, recognizedText, lines,
    supplierName: typeof value.supplierName === "string" ? value.supplierName.trim().slice(0, 300) : "",
    invoiceNumber: typeof value.invoiceNumber === "string" ? value.invoiceNumber.trim().slice(0, 120) : "",
    invoiceDate: isIsoDate(value.invoiceDate) ? value.invoiceDate : "",
    totalCents: Number.isSafeInteger(total) && Number(total) > 0 ? Number(total) : null,
  };
}

function jsonError(error: string, status: number) {
  return Response.json({ error }, { status, headers: { "Cache-Control": "private, no-store" } });
}
