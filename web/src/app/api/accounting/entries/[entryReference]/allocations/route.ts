import { withAuthenticatedActor } from "@/server/auth/authenticated-actor";
import { errorResponse, json, readJsonObject } from "@/server/http/json-route";
import { parseAllocations, replaceEntryAllocations } from "@/server/ledger/allocations";
import { LedgerRequestError, requireOwnedWorkspace } from "@/server/ledger/repository";

export const runtime = "nodejs";

/** Shares an entry between several categories, or removes the split with an empty list. Payment entries included. */
export async function PUT(request: Request, { params }: { params: Promise<{ entryReference: string }> }) {
  try {
    const { entryReference } = await params;
    if (!entryReference || entryReference.length > 128 || entryReference.includes("\0")) throw new LedgerRequestError("Écriture introuvable.", 404);
    const body = await readJsonObject(request);
    const parts = parseAllocations(body.allocations);
    await withAuthenticatedActor(request, async (client, _identity, actorId) => {
      const workspaceId = await requireOwnedWorkspace(client, body.workspaceId);
      const entry = await client.query<{ id: string }>("SELECT id FROM app.financial_entry WHERE workspace_id = $1 AND external_reference = $2", [workspaceId, entryReference]);
      if (!entry.rows[0]) throw new LedgerRequestError("Écriture introuvable.", 404);
      await replaceEntryAllocations(client, workspaceId, actorId, entry.rows[0].id, parts);
    });
    return json({ allocations: parts });
  } catch (error) {
    return errorResponse(error, "La répartition n’a pas pu être enregistrée.", {
      "23514": ["Les parts doivent faire exactement le montant de l’écriture.", 422],
      "23505": ["Chaque rubrique ne peut apparaître qu’une fois.", 422],
    });
  }
}
