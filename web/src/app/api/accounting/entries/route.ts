import { logFailure } from "@/server/http/log-failure";
import { listYearEntries } from "@/server/ledger/year-entries";
import { AccessConfigurationError } from "@/server/auth/cloudflare-access";
import {
  RequestAuthorizationError,
  withAuthenticatedActor,
} from "@/server/auth/authenticated-actor";
import {
  appendAuditEvent,
  LedgerRequestError,
  parseLedgerEntry,
  requireOwnedWorkspace,
  writeEntry,
} from "@/server/ledger/repository";
import { readUtf8Body, RequestBodyError } from "@/server/http/request-body";

export const runtime = "nodejs";

const MAX_BODY_BYTES = 16 * 1024;

export async function GET(request: Request) {
  try {
    const url = new URL(request.url);
    const workspaceId = url.searchParams.get("workspaceId");
    const yearText = url.searchParams.get("year");
    const archivedOnly = url.searchParams.get("archived") === "true";
    const year = yearText && /^\d{4}$/.test(yearText) ? Number(yearText) : NaN;
    if (!Number.isInteger(year) || year < 1900 || year > 2200) {
      throw new LedgerRequestError("Année fiscale invalide.", 422);
    }

    const entries = await withAuthenticatedActor(request, async (client) => {
      const ownerWorkspaceId = await requireOwnedWorkspace(client, workspaceId);
      return listYearEntries(client, ownerWorkspaceId, year, archivedOnly);
    });

    return json(entries);
  } catch (error) {
    return errorResponse(error);
  }
}

export async function POST(request: Request) {
  try {
    const body = await readJson(request);
    const workspaceId = body.workspaceId;
    const entry = parseLedgerEntry(body.entry);

    await withAuthenticatedActor(request, async (client, _identity, actorId) => {
      const ownerWorkspaceId = await requireOwnedWorkspace(client, workspaceId);
      await writeEntry(client, ownerWorkspaceId, actorId, entry, "insert");
    });

    return json({ id: entry.id }, 201);
  } catch (error) {
    return errorResponse(error);
  }
}

export async function PATCH(request: Request) {
  try {
    const body = await readJson(request);
    const entry = parseLedgerEntry(body.entry);

    await withAuthenticatedActor(request, async (client, _identity, actorId) => {
      const workspaceId = await requireOwnedWorkspace(client, body.workspaceId);
      const linkedPayment = await client.query(
        `SELECT 1 FROM app.invoice_payment ip JOIN app.financial_entry e
           ON e.workspace_id = ip.workspace_id AND e.id = ip.financial_entry_id
         WHERE e.workspace_id = $1 AND e.external_reference = $2`, [workspaceId, entry.id],
      );
      if (linkedPayment.rows.length) throw new LedgerRequestError("Cette écriture vient d’un paiement de facture. Modifiez le paiement depuis la facture pour garder les deux vues cohérentes.", 409);
      const linkedRefund = await client.query(
        `SELECT 1 FROM app.project_movement pm JOIN app.financial_entry e
           ON e.workspace_id = pm.workspace_id AND e.id = pm.financial_entry_id
         WHERE e.workspace_id = $1 AND e.external_reference = $2`, [workspaceId, entry.id],
      );
      if (linkedRefund.rows.length) throw new LedgerRequestError("Cette écriture vient d’un remboursement fournisseur. Modifiez le mouvement depuis son chantier pour garder les deux vues cohérentes.", 409);
      await writeEntry(client, workspaceId, actorId, entry, "update");
    });

    return json({ id: entry.id });
  } catch (error) {
    return errorResponse(error);
  }
}

export async function DELETE(request: Request) {
  try {
    const body = await readJson(request);
    if (typeof body.id !== "string" || body.id.length < 1 || body.id.length > 128) {
      throw new LedgerRequestError("Identifiant d'écriture invalide.", 422);
    }

    await withAuthenticatedActor(request, async (client, _identity, actorId) => {
      const workspaceId = await requireOwnedWorkspace(client, body.workspaceId);
      const linkedPayment = await client.query(
        `SELECT 1 FROM app.invoice_payment ip JOIN app.financial_entry e
           ON e.workspace_id = ip.workspace_id AND e.id = ip.financial_entry_id
         WHERE e.workspace_id = $1 AND e.external_reference = $2`, [workspaceId, body.id],
      );
      if (linkedPayment.rows.length) throw new LedgerRequestError("Cette écriture vient d’un paiement de facture et ne peut pas être archivée ici.", 409);
      const linkedRefund = await client.query(
        `SELECT 1 FROM app.project_movement pm JOIN app.financial_entry e
           ON e.workspace_id = pm.workspace_id AND e.id = pm.financial_entry_id
         WHERE e.workspace_id = $1 AND e.external_reference = $2`, [workspaceId, body.id],
      );
      if (linkedRefund.rows.length) throw new LedgerRequestError("Cette écriture vient d’un remboursement fournisseur et ne peut pas être archivée ici.", 409);
      const removed = await client.query<{ id: string; tax_year: number; occurred_on: string; description: string; amount_cents: string }>(
        `UPDATE app.financial_entry
         SET archived_at = now(), archived_by = $3, updated_at = now()
         WHERE workspace_id = $1 AND external_reference = $2 AND archived_at IS NULL
         RETURNING id, tax_year, occurred_on::text, description, amount_cents::text`,
        [workspaceId, body.id, actorId],
      );
      if (!removed.rows[0]) throw new LedgerRequestError("Écriture introuvable ou déjà archivée.", 404);
      const entry = removed.rows[0];
      await appendAuditEvent(client, workspaceId, actorId, "ledger_entry_archived", entry.id,
        { taxYear: entry.tax_year, occurredOn: entry.occurred_on, description: entry.description, amountCents: Number(entry.amount_cents) });
    });

    return json({ archived: true });
  } catch (error) {
    return errorResponse(error);
  }
}

async function readJson(request: Request): Promise<Record<string, unknown>> {
  const text = await readUtf8Body(request, MAX_BODY_BYTES);
  try {
    const parsed: unknown = JSON.parse(text);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      throw new LedgerRequestError("Corps JSON invalide.", 400);
    }
    return parsed as Record<string, unknown>;
  } catch (error) {
    if (error instanceof LedgerRequestError) throw error;
    throw new LedgerRequestError("Corps JSON invalide.", 400);
  }
}


function json(value: unknown, status = 200) {
  return Response.json(value, {
    status,
    headers: { "Cache-Control": "private, no-store" },
  });
}

function errorResponse(error: unknown) {
  if (error instanceof RequestBodyError) return json({ error: error.message }, error.status);
  if (error instanceof LedgerRequestError) return json({ error: error.message }, error.status);
  if (error instanceof RequestAuthorizationError) return json({ error: error.message }, error.status);
  if (error instanceof AccessConfigurationError) return json({ error: "Authentication is not configured." }, 503);

  const code = (error as { code?: string } | null)?.code;
  if (code === "23505") return json({ error: "Cette écriture est déjà enregistrée. Rechargez la page pour la voir." }, 409);
  if (code === "23503" || code === "23514") return json({ error: "Les références ou montants de l'écriture sont invalides." }, 422);

  logFailure("Accounting entry request failed.", error);
  return json({ error: "Le registre comptable est indisponible." }, 503);
}
