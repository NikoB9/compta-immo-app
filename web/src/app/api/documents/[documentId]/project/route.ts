import type { PoolClient } from "pg";
import { AccessConfigurationError } from "@/server/auth/cloudflare-access";
import { RequestAuthorizationError, withAuthenticatedActor } from "@/server/auth/authenticated-actor";
import { readUtf8Body, RequestBodyError } from "@/server/http/request-body";
import { errorResponse, readJsonObject } from "@/server/http/json-route";
import { linkInvoiceToProject } from "@/server/ledger/corrections";
import { appendAuditEvent, isUuid, LedgerRequestError, requireOwnedWorkspace } from "@/server/ledger/repository";

function json(body: unknown, status = 200) {
  return Response.json(body, { status, headers: { "Cache-Control": "private, no-store" } });
}

export async function POST(request: Request, context: { params: Promise<{ documentId: string }> }) {
  try {
    const { documentId } = await context.params;
    if (!request.headers.get("content-type")?.startsWith("application/json")) return json({ error: "JSON requis." }, 415);
    const body = JSON.parse(await readUtf8Body(request, 4096));
    if (!isUuid(documentId) || !isUuid(body?.projectId) || !isUuid(body.workspaceId)
      || (body.invoiceId != null && !isUuid(body.invoiceId))
      || (body.entryRef != null && (typeof body.entryRef !== "string" || !body.entryRef.trim() || body.entryRef.length > 128))
      || (body.invoiceId == null) === (body.entryRef == null)) {
      return json({ error: "Références de rattachement invalides." }, 422);
    }
    const payments = await withAuthenticatedActor(request, async (client) => {
      const workspace = await requireOwnedWorkspace(client, body.workspaceId);
      if (body.invoiceId) return linkInvoiceToProject(client, workspace, body.invoiceId, documentId, body.projectId);
      const result = await client.query<{ count: number }>(
        "SELECT app_private.link_accounting_document($1,$2,$3,NULL,$4) AS count",
        [workspace, documentId, body.projectId, body.entryRef],
      );
      return result.rows[0].count;
    });
    return json({ payments });
  } catch (error) {
    if (error instanceof SyntaxError) return json({ error: "JSON invalide." }, 400);
    if (error instanceof LedgerRequestError || error instanceof RequestAuthorizationError || error instanceof RequestBodyError) {
      return json({ error: error.message }, error.status);
    }
    if (error instanceof AccessConfigurationError) return json({ error: "Authentification indisponible." }, 503);
    const code = (error as { code?: string })?.code;
    if (code === "23505") return json({ error: "Cette pièce est déjà liée à une facture ou à un autre chantier." }, 409);
    if (code === "P0002") return json({ error: "Choisissez un chantier actif du même bien que la pièce." }, 422);
    return json({ error: "Rattachement indisponible. Actualisez la page avant de réessayer." }, 503);
  }
}

/**
 * Takes a ledger attachment or a document of the project (quote, plan, photo) off the project. An attachment is
 * unlinked and stays among the private documents. A document stays with the project, hidden from guests, so the
 * owner can put it back. Invoices use their own project route; proofs and mandates stay with their record.
 */
export async function DELETE(request: Request, context: { params: Promise<{ documentId: string }> }) {
  try {
    await withSharedDocument(request, context, async (client, workspaceId, actorId, documentId, projectId) => {
      if (await setRemoved(client, workspaceId, actorId, documentId, projectId, true)) return;
      const unlinked = await client.query(
        `DELETE FROM app.project_document pd WHERE pd.workspace_id = $1 AND pd.document_id = $2 AND pd.project_id = $3 AND pd.accounting_attachment
           AND NOT EXISTS (SELECT 1 FROM app.project_movement m WHERE m.workspace_id = pd.workspace_id AND m.project_id = pd.project_id AND m.evidence_document_id = pd.document_id)`,
        [workspaceId, documentId, projectId],
      );
      if (!unlinked.rowCount) throw new LedgerRequestError("Ce document sert de facture, de preuve ou de mandat. Il ne peut pas être retiré ici.", 409);
      await appendAuditEvent(client, workspaceId, actorId, "accounting_document_unlinked", documentId, { projectId }, "stored_document");
    });
    return json({ projectId: null });
  } catch (error) {
    return errorResponse(error, "Le document n’a pas pu être retiré.");
  }
}

/** Puts back a document taken off the project. */
export async function PATCH(request: Request, context: { params: Promise<{ documentId: string }> }) {
  try {
    await withSharedDocument(request, context, async (client, workspaceId, actorId, documentId, projectId) => {
      if (!await setRemoved(client, workspaceId, actorId, documentId, projectId, false)) throw new LedgerRequestError("Document retiré introuvable.", 404);
    });
    return json({ removed: false });
  } catch (error) {
    return errorResponse(error, "Le document n’a pas pu être remis.");
  }
}

async function withSharedDocument(request: Request, context: { params: Promise<{ documentId: string }> },
  operation: (client: PoolClient, workspaceId: string, actorId: string, documentId: string, projectId: string) => Promise<void>) {
  const { documentId } = await context.params;
  const body = await readJsonObject(request);
  const projectId = body.projectId;
  if (!isUuid(documentId) || !isUuid(projectId)) throw new LedgerRequestError("Document introuvable.", 404);
  await withAuthenticatedActor(request, async (client, _identity, actorId) =>
    operation(client, await requireOwnedWorkspace(client, body.workspaceId), actorId, documentId, projectId));
}

/** Takes a shared document off the project or puts it back, and records it. False when there is no such document. */
async function setRemoved(client: PoolClient, workspaceId: string, actorId: string, documentId: string, projectId: string, removed: boolean) {
  const changed = await client.query(
    `UPDATE app.project_document SET removed_at = CASE WHEN $4 THEN now() END
     WHERE workspace_id = $1 AND document_id = $2 AND project_id = $3 AND shared_as_document AND (removed_at IS NULL) = $4`,
    [workspaceId, documentId, projectId, removed],
  );
  if (!changed.rowCount) return false;
  await appendAuditEvent(client, workspaceId, actorId, removed ? "project_document_removed" : "project_document_restored", documentId, { projectId }, "stored_document");
  return true;
}
