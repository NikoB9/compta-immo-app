import { AccessConfigurationError } from "@/server/auth/cloudflare-access";
import { RequestAuthorizationError } from "@/server/auth/authenticated-actor";
import { logFailure } from "@/server/http/log-failure";
import { readUtf8Body, RequestBodyError } from "@/server/http/request-body";
import { LedgerRequestError } from "@/server/ledger/repository";

export function json(value: unknown, status = 200) {
  return Response.json(value, { status, headers: { "Cache-Control": "private, no-store" } });
}

export async function readJsonObject(request: Request, maxBytes = 16 * 1024) {
  if (!request.headers.get("content-type")?.startsWith("application/json")) throw new LedgerRequestError("Corps JSON requis.", 400);
  const text = await readUtf8Body(request, maxBytes);
  let value: unknown;
  try { value = JSON.parse(text); } catch { throw new LedgerRequestError("Corps JSON invalide.", 400); }
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new LedgerRequestError("Corps JSON invalide.", 400);
  return value as Record<string, unknown>;
}

/** @param byCode messages for the PostgreSQL error codes this route expects */
export function errorResponse(error: unknown, fallback: string, byCode: Record<string, [string, number]> = {}) {
  if (error instanceof LedgerRequestError) return json({ error: error.message, ...error.details }, error.status);
  if (error instanceof RequestBodyError || error instanceof RequestAuthorizationError) {
    return json({ error: error.message }, error.status);
  }
  if (error instanceof AccessConfigurationError) return json({ error: "Authentication is not configured." }, 503);
  const known = byCode[(error as { code?: string } | null)?.code ?? ""];
  if (known) return json({ error: known[0] }, known[1]);
  logFailure(fallback, error);
  return json({ error: fallback }, 503);
}

export function requiredText(value: unknown, maxLength: number, label: string) {
  const text = optionalText(value, maxLength, label);
  if (!text) throw new LedgerRequestError(`${label} obligatoire.`, 422);
  return text;
}

export function optionalText(value: unknown, maxLength: number, label: string) {
  if (value === undefined || value === null) return null;
  if (typeof value !== "string" || value.trim().length > maxLength || value.includes("\0")) throw new LedgerRequestError(`${label} invalide.`, 422);
  return value.trim() || null;
}

export function isIsoDate(value: unknown): value is string {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00.000Z`);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
}
