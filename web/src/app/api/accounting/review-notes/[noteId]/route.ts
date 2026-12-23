import { withAuthenticatedActor } from "@/server/auth/authenticated-actor";
import { errorResponse, json, readJsonObject } from "@/server/http/json-route";
import { isUuid, LedgerRequestError, requireOwnedWorkspace } from "@/server/ledger/repository";
import { parseReviewNote, updateReviewNote } from "@/server/ledger/review-notes";

export const runtime = "nodejs";

/** Changes the text, the links or what became of the note. A note is never deleted. */
export async function PATCH(request: Request, { params }: { params: Promise<{ noteId: string }> }) {
  try {
    const { noteId } = await params;
    if (!isUuid(noteId)) throw new LedgerRequestError("Note introuvable.", 404);
    const body = await readJsonObject(request);
    const fields = parseReviewNote(body);
    await withAuthenticatedActor(request, async (client, _identity, actorId) =>
      updateReviewNote(client, await requireOwnedWorkspace(client, body.workspaceId), actorId, noteId, fields));
    return json({ id: noteId });
  } catch (error) { return errorResponse(error, "La note n’a pas pu être modifiée."); }
}
