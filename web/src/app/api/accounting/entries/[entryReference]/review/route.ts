import { logFailure } from "@/server/http/log-failure";
import { AccessConfigurationError } from "@/server/auth/cloudflare-access";
import { RequestAuthorizationError, withAuthenticatedActor } from "@/server/auth/authenticated-actor";
import { isAllocated } from "@/server/ledger/allocations";
import { appendAuditEvent, LedgerRequestError, requireOwnedWorkspace } from "@/server/ledger/repository";
import { readUtf8Body, RequestBodyError } from "@/server/http/request-body";

export const runtime = "nodejs";
const MAX_BODY_BYTES = 8 * 1024;
type RouteContext = { params: Promise<{ entryReference: string }> };
type ReviewStatus = "needs_review" | "confirmed" | "excluded";

export async function PATCH(request: Request, { params }: RouteContext) {
  try {
    const { entryReference } = await params;
    if (!entryReference || entryReference.length > 128 || entryReference.includes("\0")) throw new LedgerRequestError("Identifiant d’écriture invalide.", 422);
    const body = await readJson(request);
    if (body.status !== "needs_review" && body.status !== "confirmed" && body.status !== "excluded") {
      throw new LedgerRequestError("État de revue invalide.", 422);
    }
    const status = body.status as ReviewStatus;
    let categoryCode: string | null | undefined;
    if (body.categoryCode === undefined) categoryCode = undefined;
    else if (body.categoryCode === null || body.categoryCode === "") categoryCode = null;
    else if (typeof body.categoryCode === "string" && /^[A-Za-z0-9_-]{1,80}$/.test(body.categoryCode)) categoryCode = body.categoryCode;
    else throw new LedgerRequestError("Catégorie invalide.", 422);

    const updated = await withAuthenticatedActor(request, async (client, _identity, actorId) => {
      const workspaceId = await requireOwnedWorkspace(client, body.workspaceId);
      const entryResult = await client.query<{ id: string; entry_type: "income" | "expense"; category_code_snapshot: string | null }>(
        `SELECT id, entry_type, category_code_snapshot
         FROM app.financial_entry WHERE workspace_id = $1 AND external_reference = $2 AND archived_at IS NULL FOR UPDATE`,
        [workspaceId, entryReference],
      );
      const entry = entryResult.rows[0];
      if (!entry) throw new LedgerRequestError("Écriture introuvable.", 404);
      if (categoryCode !== undefined && categoryCode !== entry.category_code_snapshot && await isAllocated(client, workspaceId, entry.id)) {
        throw new LedgerRequestError("Cette écriture est répartie sur plusieurs rubriques. Modifiez sa répartition, ou retirez-la pour lui donner une seule catégorie.", 409);
      }
      const selectedCategory = categoryCode === undefined ? entry.category_code_snapshot : categoryCode;
      let categoryId: string | null = null;
      if (selectedCategory) {
        const categoryResult = await client.query<{ id: string }>(
          `SELECT id FROM app.category
           WHERE workspace_id = $1 AND code = $2 AND entry_type = $3 AND active`,
          [workspaceId, selectedCategory, entry.entry_type],
        );
        categoryId = categoryResult.rows[0]?.id ?? null;
        if (!categoryId && status === "confirmed") {
          throw new LedgerRequestError("Pour confirmer cette écriture, choisissez une catégorie active du même type.", 422);
        }
        if (!categoryId && selectedCategory && categoryCode !== undefined) throw new LedgerRequestError("Cette catégorie n’est pas disponible pour ce type d’écriture.", 422);
      }
      const saved = await client.query<{ id: string }>(
        `UPDATE app.financial_entry
         SET category_id = $3, category_code_snapshot = $4, review_status = $5, updated_at = now()
         WHERE workspace_id = $1 AND id = $2 RETURNING id`,
        [workspaceId, entry.id, categoryId, categoryId ? selectedCategory : null, status],
      );
      await appendAuditEvent(client, workspaceId, actorId, `ledger_entry_${status}`, saved.rows[0].id,
        { status, categoryCode: categoryId ? selectedCategory : null });
      return { status, categoryCode: categoryId ? selectedCategory : null };
    });
    return json(updated);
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
  logFailure("Accounting review request failed.", error);
  return json({ error: "La revue comptable est indisponible." }, 503);
}
