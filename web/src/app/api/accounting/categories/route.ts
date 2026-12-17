import { logFailure } from "@/server/http/log-failure";
import { AccessConfigurationError } from "@/server/auth/cloudflare-access";
import { RequestAuthorizationError, withAuthenticatedActor } from "@/server/auth/authenticated-actor";
import { appendAuditEvent, isUuid, LedgerRequestError, requireOwnedWorkspace } from "@/server/ledger/repository";
import { readUtf8Body, RequestBodyError } from "@/server/http/request-body";

export const runtime = "nodejs";
const MAX_BODY_BYTES = 8 * 1024;

export async function GET(request: Request) {
  try {
    const workspaceId = new URL(request.url).searchParams.get("workspaceId");
    if (!isUuid(workspaceId)) throw new LedgerRequestError("Espace de travail invalide.", 422);
    const categories = await withAuthenticatedActor(request, async (client) => {
      const ownerWorkspaceId = await requireOwnedWorkspace(client, workspaceId);
      const result = await client.query(
        `SELECT code, label, entry_type AS "entryType"
         FROM app.category WHERE workspace_id = $1 AND active
         ORDER BY entry_type, label, code`, [ownerWorkspaceId],
      );
      return result.rows;
    });
    return json(categories);
  } catch (error) { return errorResponse(error); }
}

export async function POST(request: Request) {
  try {
    const body = await readJson(request);
    const workspaceId = body.workspaceId;
    if (typeof body.code !== "string" || !/^[A-Za-z0-9_-]{1,80}$/.test(body.code.trim())) {
      throw new LedgerRequestError("Utilisez un code de catégorie de 1 à 80 lettres, chiffres, tirets ou tirets bas.", 422);
    }
    if (typeof body.label !== "string" || !body.label.trim() || body.label.trim().length > 120 || body.label.includes("\0")) {
      throw new LedgerRequestError("Le nom de catégorie est invalide.", 422);
    }
    if (body.entryType !== "income" && body.entryType !== "expense") {
      throw new LedgerRequestError("Choisissez une catégorie de recette ou de dépense.", 422);
    }
    const code = body.code.trim();
    const label = body.label.trim();
    const entryType = body.entryType;

    const category = await withAuthenticatedActor(request, async (client, _identity, actorId) => {
      const ownerWorkspaceId = await requireOwnedWorkspace(client, workspaceId);
      const result = await client.query<{ id: string; code: string; label: string; entryType: "income" | "expense" }>(
        `INSERT INTO app.category (workspace_id, code, label, entry_type)
         VALUES ($1, $2, $3, $4)
         RETURNING id, code, label, entry_type AS "entryType"`,
        [ownerWorkspaceId, code, label, entryType],
      );
      await appendAuditEvent(client, ownerWorkspaceId, actorId, "accounting_category_created", result.rows[0].id,
        { code, label, entryType }, "category");
      return result.rows[0];
    });
    return json(category, 201);
  } catch (error) { return errorResponse(error); }
}

async function readJson(request: Request) {
  const text = await readUtf8Body(request, MAX_BODY_BYTES);
  try {
    const value: unknown = JSON.parse(text);
    if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error();
    return value as Record<string, unknown>;
  } catch { throw new LedgerRequestError("Corps JSON invalide.", 400); }
}

function json(value: unknown, status = 200) { return Response.json(value, { status, headers: { "Cache-Control": "private, no-store" } }); }
function errorResponse(error: unknown) {
  if (error instanceof RequestBodyError || error instanceof LedgerRequestError || error instanceof RequestAuthorizationError) return json({ error: error.message }, error.status);
  if (error instanceof AccessConfigurationError) return json({ error: "Authentication is not configured." }, 503);
  if ((error as { code?: string } | null)?.code === "23505") return json({ error: "Ce code de catégorie existe déjà dans cet espace." }, 409);
  logFailure("Accounting category request failed.", error);
  return json({ error: "Les catégories sont indisponibles." }, 503);
}
