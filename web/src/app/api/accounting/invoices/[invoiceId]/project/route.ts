import { withAuthenticatedActor } from "@/server/auth/authenticated-actor";
import { errorResponse, json, readJsonObject } from "@/server/http/json-route";
import { assignInvoiceProject } from "@/server/ledger/corrections";
import { isUuid, LedgerRequestError, requireOwnedWorkspace } from "@/server/ledger/repository";

export const runtime = "nodejs";

/** Links the invoice to one project, moves it, or detaches it with `projectId: null`. */
export async function PUT(request: Request, { params }: { params: Promise<{ invoiceId: string }> }) {
  try {
    const { invoiceId } = await params;
    const body = await readJsonObject(request);
    if (!isUuid(invoiceId)) throw new LedgerRequestError("Facture introuvable.", 404);
    const projectId = body.projectId;
    if (projectId !== null && !isUuid(projectId)) throw new LedgerRequestError("Chantier invalide.", 422);
    await withAuthenticatedActor(request, async (client, _identity, actorId) => {
      const workspaceId = await requireOwnedWorkspace(client, body.workspaceId);
      await assignInvoiceProject(client, workspaceId, actorId, invoiceId, projectId);
    });
    return json({ projectId });
  } catch (error) {
    return errorResponse(error, "Le chantier de la facture n’a pas pu être modifié.", {
      "23505": ["Cette pièce est déjà liée à une autre facture ou à un autre chantier.", 409],
      P0002: ["Choisissez un chantier actif du même bien que la facture.", 422],
    });
  }
}
