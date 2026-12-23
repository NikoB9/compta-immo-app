import { deleteSignature, readSignature, saveSignature, type SignatureOwner } from "@/server/documents/profile-signature";
import { requirePreparableUser } from "@/server/ledger/people";
import { appendAuditEvent, isUuid, LedgerRequestError, requireOwnedWorkspace } from "@/server/ledger/repository";

export const runtime = "nodejs";
type RouteContext = { params: Promise<{ userId: string }> };

/** The signature image of a person whose arrival the administrator prepares. */
function preparedUser(request: Request, { params }: RouteContext): SignatureOwner {
  return async (client, actorId, write) => {
    const { userId } = await params;
    if (!isUuid(userId)) throw new LedgerRequestError("Utilisateur introuvable.", 404);
    const workspaceId = await requireOwnedWorkspace(client, new URL(request.url).searchParams.get("workspaceId"));
    await requirePreparableUser(client, userId);
    if (write) await appendAuditEvent(client, workspaceId, actorId, "user_signature_prepared", userId, { userId }, "user_account");
    return userId;
  };
}

export function GET(request: Request, context: RouteContext) {
  return readSignature(request, preparedUser(request, context));
}

export function PUT(request: Request, context: RouteContext) {
  return saveSignature(request, preparedUser(request, context));
}

export function DELETE(request: Request, context: RouteContext) {
  return deleteSignature(request, preparedUser(request, context));
}
