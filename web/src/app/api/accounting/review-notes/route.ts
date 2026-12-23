import { withAuthenticatedActor } from "@/server/auth/authenticated-actor";
import { errorResponse, json, readJsonObject } from "@/server/http/json-route";
import { LedgerRequestError, requireOwnedWorkspace } from "@/server/ledger/repository";
import { createReviewNote, listReviewNotes, parseReviewNote } from "@/server/ledger/review-notes";

export const runtime = "nodejs";
const FAILURE = "Les notes de revue sont indisponibles.";

function parseYear(value: unknown) {
  const year = typeof value === "string" && /^\d{4}$/.test(value) ? Number(value) : value;
  if (!Number.isInteger(year) || (year as number) < 1900 || (year as number) > 2200) throw new LedgerRequestError("Année fiscale invalide.", 422);
  return year as number;
}

export async function GET(request: Request) {
  try {
    const url = new URL(request.url);
    const year = parseYear(url.searchParams.get("year"));
    const notes = await withAuthenticatedActor(request, async (client) =>
      listReviewNotes(client, await requireOwnedWorkspace(client, url.searchParams.get("workspaceId")), year));
    return json(notes);
  } catch (error) { return errorResponse(error, FAILURE); }
}

export async function POST(request: Request) {
  try {
    const body = await readJsonObject(request);
    const taxYear = parseYear(body.taxYear);
    const fields = parseReviewNote(body);
    const id = await withAuthenticatedActor(request, async (client, _identity, actorId) =>
      createReviewNote(client, await requireOwnedWorkspace(client, body.workspaceId), actorId, taxYear, fields));
    return json({ id }, 201);
  } catch (error) { return errorResponse(error, "La note n’a pas pu être enregistrée."); }
}
