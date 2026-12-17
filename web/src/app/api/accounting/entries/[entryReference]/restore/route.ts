import { logFailure } from "@/server/http/log-failure";
import { AccessConfigurationError } from "@/server/auth/cloudflare-access";
import { RequestAuthorizationError, withAuthenticatedActor } from "@/server/auth/authenticated-actor";
import { appendAuditEvent, LedgerRequestError, requireOwnedWorkspace } from "@/server/ledger/repository";
import { readUtf8Body, RequestBodyError } from "@/server/http/request-body";

export const runtime = "nodejs";
type RouteContext = { params: Promise<{ entryReference: string }> };

export async function POST(request: Request, { params }: RouteContext) {
  try {
    const { entryReference } = await params;
    if (!entryReference || entryReference.length > 128 || entryReference.includes("\0")) {
      throw new LedgerRequestError("Identifiant d’écriture invalide.", 422);
    }
    const body = await readJson(request);
    const result = await withAuthenticatedActor(request, async (client, _identity, actorId) => {
      const workspaceId = await requireOwnedWorkspace(client, body.workspaceId);
      const restored = await client.query<{ id: string; tax_year: number; occurred_on: string; description: string; amount_cents: string }>(
        `UPDATE app.financial_entry
         SET archived_at = NULL, archived_by = NULL, updated_at = now()
         WHERE workspace_id = $1 AND external_reference = $2 AND archived_at IS NOT NULL
         RETURNING id, tax_year, occurred_on::text, description, amount_cents::text`,
        [workspaceId, entryReference],
      );
      const entry = restored.rows[0];
      if (!entry) throw new LedgerRequestError("Écriture archivée introuvable.", 404);
      await appendAuditEvent(client, workspaceId, actorId, "ledger_entry_restored", entry.id,
        { taxYear: entry.tax_year, occurredOn: entry.occurred_on, description: entry.description, amountCents: Number(entry.amount_cents) });
      return { restored: true };
    });
    return Response.json(result, { headers: { "Cache-Control": "private, no-store" } });
  } catch (error) {
    if (error instanceof RequestBodyError || error instanceof LedgerRequestError || error instanceof RequestAuthorizationError) {
      return Response.json({ error: error.message }, { status: error.status, headers: { "Cache-Control": "private, no-store" } });
    }
    if (error instanceof AccessConfigurationError) return Response.json({ error: "Authentication is not configured." }, { status: 503 });
    logFailure("Accounting entry restore request failed.", error);
    return Response.json({ error: "La restauration de l’écriture comptable est indisponible." }, { status: 503 });
  }
}

async function readJson(request: Request): Promise<Record<string, unknown>> {
  const text = await readUtf8Body(request, 8 * 1024);
  try {
    const value: unknown = JSON.parse(text);
    if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error();
    return value as Record<string, unknown>;
  } catch {
    throw new LedgerRequestError("Corps JSON invalide.", 400);
  }
}
