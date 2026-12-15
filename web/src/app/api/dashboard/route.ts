import { AccessConfigurationError } from "@/server/auth/cloudflare-access";
import { RequestAuthorizationError, withAuthenticatedActor } from "@/server/auth/authenticated-actor";
import { isUuid, LedgerRequestError, requireOwnedWorkspace } from "@/server/ledger/repository";
import { reconcileDebours } from "../../../../../packages/domain/src/reconcile-debours.js";

export const runtime = "nodejs";

type Movement = {
  project_id: string;
  movement_type: "advance" | "supplier_payment" | "reimbursement" | "supplier_refund" | "return";
  amount_cents: string;
  invoice_id: string | null;
  received_by: "owner" | "mandatary" | "other" | null;
  paid_by: "owner" | "mandatary" | "other" | null;
};

export async function GET(request: Request) {
  try {
    const workspaceId = new URL(request.url).searchParams.get("workspaceId");
    if (!isUuid(workspaceId)) throw new LedgerRequestError("Espace de travail invalide.", 422);

    const summary = await withAuthenticatedActor(request, async (client) => {
      const ownerWorkspaceId = await requireOwnedWorkspace(client, workspaceId);
      const [invoices, ocr, mandates, projects, movements, projectInvoices] = await Promise.all([
        client.query<{ count: string; due_cents: string }>(
          `SELECT count(*)::text AS count,
                  COALESCE(sum(GREATEST(i.invoice_total_cents
                    - COALESCE((SELECT sum(py.amount_cents) FROM app.invoice_payment py
                      WHERE py.workspace_id = i.workspace_id AND py.invoice_id = i.id), 0)
                    - COALESCE((SELECT sum(pm.amount_cents) FROM app.project_movement pm
                      WHERE pm.workspace_id = i.workspace_id AND pm.invoice_id = i.id
                        AND pm.movement_type = 'supplier_payment' AND pm.invoice_payment_id IS NULL), 0), 0)), 0)::text AS due_cents
           FROM app.supplier_invoice i WHERE i.workspace_id = $1 AND i.deleted_at IS NULL
             AND i.invoice_total_cents > COALESCE((SELECT sum(py.amount_cents) FROM app.invoice_payment py
               WHERE py.workspace_id = i.workspace_id AND py.invoice_id = i.id), 0)
             + COALESCE((SELECT sum(pm.amount_cents) FROM app.project_movement pm
               WHERE pm.workspace_id = i.workspace_id AND pm.invoice_id = i.id
                 AND pm.movement_type = 'supplier_payment' AND pm.invoice_payment_id IS NULL), 0)`,
          [ownerWorkspaceId],
        ),
        client.query<{ count: string }>(
          `SELECT count(DISTINCT i.id)::text AS count
           FROM app.supplier_invoice i
           LEFT JOIN LATERAL (
             SELECT r.status FROM app.invoice_extraction_run r
             WHERE r.workspace_id = i.workspace_id AND r.invoice_id = i.id
             ORDER BY r.created_at DESC, r.id DESC LIMIT 1
           ) latest ON true
           WHERE i.workspace_id = $1 AND i.deleted_at IS NULL
             AND (latest.status IN ('queued', 'running', 'needs_review') OR EXISTS (
               SELECT 1 FROM app.invoice_line_item li
               WHERE li.workspace_id = i.workspace_id AND li.invoice_id = i.id AND li.review_status = 'needs_review'
             ))`,
          [ownerWorkspaceId],
        ),
        client.query<{ count: string }>(
          `SELECT count(*)::text AS count FROM app.project_mandate m
           WHERE m.workspace_id = $1 AND m.archived_at IS NULL AND m.lifecycle_status = 'ready_to_sign'
             AND m.source_document_id IS NULL AND EXISTS (
             SELECT 1 FROM unnest(ARRAY['mandant', 'mandataire']) AS roles(role)
             WHERE NOT EXISTS (
               SELECT 1 FROM app.project_mandate_signature s
               WHERE s.workspace_id = m.workspace_id AND s.mandate_id = m.id AND s.party_role = role
             )
           )`,
          [ownerWorkspaceId],
        ),
        client.query<{ id: string; name: string }>(
          `SELECT id, name FROM app.construction_project
           WHERE workspace_id = $1 AND status <> 'archived' ORDER BY created_at DESC, id`,
          [ownerWorkspaceId],
        ),
        client.query<Movement>(
          `SELECT m.project_id, m.movement_type, m.amount_cents::text, m.invoice_id,
                  m.received_by, ip.paid_by
           FROM app.project_movement m
           LEFT JOIN app.invoice_payment ip ON ip.workspace_id = m.workspace_id AND ip.id = m.invoice_payment_id
           JOIN app.construction_project p ON p.workspace_id = m.workspace_id AND p.id = m.project_id
           WHERE m.workspace_id = $1 AND p.status <> 'archived'`,
          [ownerWorkspaceId],
        ),
        client.query<{ project_id: string; id: string; total_cents: string }>(
          `SELECT p.id AS project_id, i.id, i.invoice_total_cents::text AS total_cents
           FROM app.construction_project p
           JOIN app.project_document d ON d.workspace_id = p.workspace_id AND d.project_id = p.id
           JOIN app.supplier_invoice i ON i.workspace_id = d.workspace_id AND i.invoice_document_id = d.document_id AND i.deleted_at IS NULL
           WHERE p.workspace_id = $1 AND p.status <> 'archived'`,
          [ownerWorkspaceId],
        ),
      ]);

      const invoicesByProject = new Map<string, Array<{ id: string; totalCents: number }>>();
      for (const invoice of projectInvoices.rows) {
        const group = invoicesByProject.get(invoice.project_id) ?? [];
        group.push({ id: invoice.id, totalCents: safeCents(invoice.total_cents) });
        invoicesByProject.set(invoice.project_id, group);
      }
      const movementsByProject = new Map<string, Movement[]>();
      for (const movement of movements.rows) {
        const group = movementsByProject.get(movement.project_id) ?? [];
        group.push(movement);
        movementsByProject.set(movement.project_id, group);
      }

      let ownerOwesMandataryCents = 0;
      let mandataryOwesOwnerCents = 0;
      let projectsToReconcile = 0;
      for (const project of projects.rows) {
        const rows = movementsByProject.get(project.id) ?? [];
        const cents = (type: Movement["movement_type"]) => rows
          .filter((row) => row.movement_type === type)
          .map((row) => ({ amountCents: safeCents(row.amount_cents) }));
        const result = reconcileDebours({
          advances: cents("advance"),
          reimbursements: cents("reimbursement"),
          supplierRefunds: rows.filter((row) => row.movement_type === "supplier_refund")
            .map((row) => ({ amountCents: safeCents(row.amount_cents), receivedBy: row.received_by ?? "mandatary" })),
          returns: cents("return"),
          invoices: invoicesByProject.get(project.id) ?? [],
          supplierPayments: rows.filter((row) => row.movement_type === "supplier_payment")
            .map((row) => ({ amountCents: safeCents(row.amount_cents), invoiceId: row.invoice_id, paidBy: row.paid_by ?? "mandatary" })),
        });
        ownerOwesMandataryCents = safeAdd(ownerOwesMandataryCents, result.ownerOwesMandataryCents);
        mandataryOwesOwnerCents = safeAdd(mandataryOwesOwnerCents, result.mandataryOwesOwnerCents);
        if (result.ownerOwesMandataryCents > 0 || result.mandataryOwesOwnerCents > 0) projectsToReconcile += 1;
      }

      return {
        pendingInvoices: Number(invoices.rows[0]?.count ?? 0),
        pendingInvoiceCents: safeCents(invoices.rows[0]?.due_cents ?? "0"),
        ocrToReview: Number(ocr.rows[0]?.count ?? 0),
        mandatesToSign: Number(mandates.rows[0]?.count ?? 0),
        projectsToReconcile,
        ownerOwesMandataryCents,
        mandataryOwesOwnerCents,
      };
    });

    return Response.json(summary, { headers: { "Cache-Control": "private, no-store" } });
  } catch (error) {
    if (error instanceof LedgerRequestError) return jsonError(error.message, error.status);
    if (error instanceof RequestAuthorizationError) return jsonError(error.message, error.status);
    if (error instanceof AccessConfigurationError) return jsonError("L’authentification n’est pas configurée.", 503);
    console.error("Dashboard summary request failed.");
    return jsonError("Le tableau de bord est temporairement indisponible.", 503);
  }
}

function safeCents(value: string) {
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed < 0) throw new RangeError("Invalid dashboard amount.");
  return parsed;
}

function safeAdd(left: number, right: number) {
  const total = left + right;
  if (!Number.isSafeInteger(total)) throw new RangeError("Dashboard total exceeds the safe integer range.");
  return total;
}

function jsonError(message: string, status: number) {
  return Response.json({ error: message }, { status, headers: { "Cache-Control": "private, no-store" } });
}
