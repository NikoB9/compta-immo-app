import { withAuthenticatedActor } from "@/server/auth/authenticated-actor";
import { errorResponse, json, optionalText, readJsonObject, requiredText } from "@/server/http/json-route";
import { findInvoiceDuplicate } from "@/server/ledger/duplicates";
import { LedgerRequestError, requireOwnedWorkspace } from "@/server/ledger/repository";

export const runtime = "nodejs";

/** Lets the project page warn before it uploads a file that the project members could then read. */
export async function POST(request: Request) {
  try {
    const body = await readJsonObject(request);
    const { sha256, totalCents } = body;
    if (sha256 !== null && (typeof sha256 !== "string" || !/^[0-9a-f]{64}$/.test(sha256))) throw new LedgerRequestError("Empreinte de fichier invalide.", 422);
    if (!Number.isSafeInteger(totalCents) || Number(totalCents) <= 0) throw new LedgerRequestError("Le total doit être positif et en centimes.", 422);
    const candidate = {
      supplierName: requiredText(body.supplierName, 300, "Fournisseur"),
      invoiceNumber: optionalText(body.invoiceNumber, 120, "Numéro de facture"),
      totalCents: Number(totalCents), sha256,
    };
    const duplicate = await withAuthenticatedActor(request, async (client) =>
      findInvoiceDuplicate(client, await requireOwnedWorkspace(client, body.workspaceId), candidate));
    return json({ duplicate });
  } catch (error) { return errorResponse(error, "La recherche de doublon a échoué."); }
}
