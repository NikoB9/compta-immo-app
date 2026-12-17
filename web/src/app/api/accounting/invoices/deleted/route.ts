import { logFailure } from "@/server/http/log-failure";
import { AccessConfigurationError } from "@/server/auth/cloudflare-access";
import { RequestAuthorizationError, withAuthenticatedActor } from "@/server/auth/authenticated-actor";
import { LedgerRequestError, requireOwnedWorkspace } from "@/server/ledger/repository";

export const runtime = "nodejs";

export async function GET(request: Request) {
  try {
    const workspaceId = new URL(request.url).searchParams.get("workspaceId");
    const invoices = await withAuthenticatedActor(request, async (client) => {
      const ownerWorkspaceId = await requireOwnedWorkspace(client, workspaceId);
      const result = await client.query(
        `SELECT i.id, i.supplier_name AS "supplierName", i.invoice_number AS "invoiceNumber",
                i.invoice_date::text AS "invoiceDate", i.invoice_total_cents::text AS "totalCents",
                i.invoice_document_id AS "documentId", d.original_filename AS filename,
                i.deleted_at AS "deletedAt", b.label AS "buildingLabel"
         FROM app.supplier_invoice i
         JOIN app.stored_document d ON d.workspace_id = i.workspace_id AND d.id = i.invoice_document_id
         JOIN app.building_address b ON b.workspace_id = i.workspace_id AND b.id = i.building_id
         WHERE i.workspace_id = $1 AND i.deleted_at IS NOT NULL
         ORDER BY i.deleted_at DESC, i.id`, [ownerWorkspaceId],
      );
      return result.rows.map((row) => {
        const totalCents = Number(row.totalCents);
        if (!Number.isSafeInteger(totalCents) || totalCents < 0) throw new Error("Invalid stored invoice total.");
        return { ...row, totalCents };
      });
    });
    return Response.json(invoices, { headers: { "Cache-Control": "private, no-store" } });
  } catch (error) {
    if (error instanceof LedgerRequestError || error instanceof RequestAuthorizationError) {
      return Response.json({ error: error.message }, { status: error.status, headers: { "Cache-Control": "private, no-store" } });
    }
    if (error instanceof AccessConfigurationError) return Response.json({ error: "Authentication is not configured." }, { status: 503 });
    logFailure("Deleted invoices request failed.", error);
    return Response.json({ error: "Impossible de charger les factures supprimées." }, { status: 503 });
  }
}
