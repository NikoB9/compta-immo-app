import { AccessConfigurationError } from "@/server/auth/cloudflare-access";
import { RequestAuthorizationError, withAuthenticatedActor } from "@/server/auth/authenticated-actor";
import { parseEuroToCents } from "../../../../../packages/domain/src/money.js";
import { isUuid, LedgerRequestError, requireOwnedWorkspace } from "@/server/ledger/repository";

export const runtime = "nodejs";
const MAX_QUERY_LENGTH = 120;
const MAX_RESULTS = 50;

export async function GET(request: Request) {
  try {
    const params = new URL(request.url).searchParams;
    const query = params.get("q")?.trim() ?? "";
    const workspaceParam = params.get("workspaceId");
    const projectParam = params.get("projectId");
    if (query.length < 2 || query.length > MAX_QUERY_LENGTH || query.includes("\0")) {
      throw new LedgerRequestError("Saisissez entre 2 et 120 caractères pour rechercher.", 422);
    }
    if (!isUuid(workspaceParam) && !isUuid(projectParam)) throw new LedgerRequestError("Choisissez un espace ou un chantier accessible.", 422);
    const minCents = parseOptionalAmount(params.get("min"), "Montant minimum");
    const maxCents = parseOptionalAmount(params.get("max"), "Montant maximum");
    if (minCents !== null && maxCents !== null && minCents > maxCents) throw new LedgerRequestError("Le montant minimum dépasse le montant maximum.", 422);
    const dateFrom = optionalDate(params.get("dateFrom"));
    const dateTo = optionalDate(params.get("dateTo"));
    if (dateFrom && dateTo && dateFrom > dateTo) throw new LedgerRequestError("La date de début dépasse la date de fin.", 422);

    const result = await withAuthenticatedActor(request, async (client) => {
      let workspaceId: string;
      let ownerAccess = false;
      if (isUuid(workspaceParam)) {
        workspaceId = await requireOwnedWorkspace(client, workspaceParam);
        ownerAccess = true;
      } else {
        workspaceId = "";
      }
      let projectId: string | null = null;
      if (projectParam) {
        if (!isUuid(projectParam)) throw new LedgerRequestError("Chantier introuvable.", 404);
        const project = await client.query<{ id: string; workspace_id: string; owner_access: boolean }>(
          `SELECT id, workspace_id, app_private.owns_workspace(workspace_id) AS owner_access
           FROM app.construction_project
           WHERE id = $1 AND (app_private.owns_workspace(workspace_id) OR app_private.is_project_member(id))`,
          [projectParam],
        );
        if (!project.rows[0]) throw new LedgerRequestError("Chantier introuvable.", 404);
        if (workspaceId && project.rows[0].workspace_id !== workspaceId) throw new LedgerRequestError("Ce chantier appartient à un autre espace.", 404);
        workspaceId = project.rows[0].workspace_id;
        ownerAccess ||= project.rows[0].owner_access;
        projectId = project.rows[0].id;
      }

      const invoices = await client.query(
        `WITH latest_ocr AS (
           SELECT DISTINCT ON (workspace_id, invoice_id) workspace_id, invoice_id, recognized_text, status
           FROM app.invoice_extraction_run
           WHERE workspace_id = $1 AND status IN ('completed', 'needs_review')
           ORDER BY workspace_id, invoice_id, created_at DESC, id DESC
         ), search AS (SELECT plainto_tsquery('french', $2) AS query)
         SELECT i.id AS "invoiceId", i.supplier_name AS "supplierName", i.invoice_number AS "invoiceNumber",
                i.invoice_date::text AS "invoiceDate", i.invoice_total_cents::text AS "amountCents",
                i.invoice_document_id AS "documentId", sd.original_filename AS "filename",
                b.label AS "buildingLabel", b.address_line1 AS "addressLine1", b.postal_code AS "postalCode", b.locality,
                u.unit_ref AS "unitRef", p.id AS "projectId", p.name AS "projectName", o.status AS "ocrStatus",
                CASE WHEN o.recognized_text IS NOT NULL
                       AND to_tsvector('french', o.recognized_text) @@ search.query
                     THEN ts_headline('french', o.recognized_text, search.query,
                       'StartSel=⟦,StopSel=⟧,MaxFragments=2,MinWords=12,MaxWords=28,FragmentDelimiter= … ')
                     ELSE COALESCE((
                       SELECT li.description FROM app.invoice_line_item li
                       WHERE li.workspace_id = i.workspace_id AND li.invoice_id = i.id
                         AND to_tsvector('french', li.description) @@ search.query
                       ORDER BY li.line_number LIMIT 1
                     ), concat_ws(' · ', i.supplier_name, i.invoice_number, b.label, u.unit_ref))
                END AS excerpt
         FROM app.supplier_invoice i
         JOIN app.stored_document sd ON sd.workspace_id = i.workspace_id AND sd.id = i.invoice_document_id
         LEFT JOIN app.building_address b ON b.workspace_id = i.workspace_id AND b.id = i.building_id
         LEFT JOIN app.unit u ON u.workspace_id = i.workspace_id AND u.id = i.unit_id
         LEFT JOIN LATERAL (
           SELECT cp.id, cp.name FROM app.project_document pd
           JOIN app.construction_project cp ON cp.workspace_id = pd.workspace_id AND cp.id = pd.project_id
           WHERE pd.workspace_id = i.workspace_id AND pd.document_id = i.invoice_document_id
           ORDER BY pd.created_at, pd.project_id LIMIT 1
         ) p ON true
         LEFT JOIN latest_ocr o ON o.workspace_id = i.workspace_id AND o.invoice_id = i.id
         CROSS JOIN search
         WHERE i.workspace_id = $1 AND i.deleted_at IS NULL
           AND ($3::uuid IS NULL OR EXISTS (
             SELECT 1 FROM app.project_document pd WHERE pd.workspace_id = i.workspace_id
               AND pd.document_id = i.invoice_document_id AND pd.project_id = $3
           ))
           AND i.invoice_total_cents >= COALESCE($4::bigint, 0)
           AND i.invoice_total_cents <= COALESCE($5::bigint, 9223372036854775807)
           AND (i.invoice_date IS NULL OR ($6::date IS NULL OR i.invoice_date >= $6::date))
           AND (i.invoice_date IS NULL OR ($7::date IS NULL OR i.invoice_date <= $7::date))
           AND (
             to_tsvector('french', concat_ws(' ', i.supplier_name, i.invoice_number, b.label, b.address_line1, b.postal_code, b.locality, u.unit_ref, p.name)) @@ search.query
             OR (o.recognized_text IS NOT NULL AND to_tsvector('french', o.recognized_text) @@ search.query)
             OR EXISTS (SELECT 1 FROM app.invoice_line_item li WHERE li.workspace_id = i.workspace_id AND li.invoice_id = i.id
               AND to_tsvector('french', li.description) @@ search.query)
             OR to_tsvector('simple', sd.original_filename) @@ plainto_tsquery('simple', $2)
           )
         ORDER BY i.invoice_date DESC NULLS LAST, i.created_at DESC, i.id
         LIMIT ${MAX_RESULTS}`,
        [workspaceId, query, projectId, minCents, maxCents, dateFrom, dateTo],
      );

      let entries: Array<Record<string, unknown>> = [];
      if (ownerAccess && !projectId) {
        const matches = await client.query(
          `WITH search AS (SELECT plainto_tsquery('french', $2) AS query)
           SELECT e.id AS "entryId", e.external_reference AS "entryReference", e.occurred_on::text AS "occurredOn",
                  e.entry_type AS "entryType", e.description, e.amount_cents::text AS "amountCents",
                  e.review_status AS "reviewStatus", b.label AS "buildingLabel", b.address_line1 AS "addressLine1",
                  u.unit_ref AS "unitRef", i.id AS "invoiceId", d.id AS "documentId", d.original_filename AS "filename"
           FROM app.financial_entry e
           JOIN app.building_address b ON b.workspace_id = e.workspace_id AND b.id = e.building_id
           LEFT JOIN app.unit u ON u.workspace_id = e.workspace_id AND u.id = e.unit_id
           LEFT JOIN app.invoice_payment ip ON ip.workspace_id = e.workspace_id AND ip.financial_entry_id = e.id
           LEFT JOIN app.supplier_invoice i ON i.workspace_id = ip.workspace_id AND i.id = ip.invoice_id
           LEFT JOIN LATERAL (
             SELECT sd.id, sd.original_filename FROM app.entry_document ed
             JOIN app.stored_document sd ON sd.workspace_id = ed.workspace_id AND sd.id = ed.document_id
             WHERE ed.workspace_id = e.workspace_id AND ed.entry_id = e.id ORDER BY sd.created_at LIMIT 1
           ) d ON true
           CROSS JOIN search
           WHERE e.workspace_id = $1 AND e.archived_at IS NULL
             AND e.amount_cents >= COALESCE($3::bigint, 0) AND e.amount_cents <= COALESCE($4::bigint, 9223372036854775807)
             AND ($5::date IS NULL OR e.occurred_on >= $5::date) AND ($6::date IS NULL OR e.occurred_on <= $6::date)
             AND (to_tsvector('french', concat_ws(' ', e.description, e.category_code_snapshot, b.label, b.address_line1, b.postal_code, b.locality, u.unit_ref)) @@ search.query
               OR to_tsvector('simple', COALESCE(d.original_filename, '')) @@ plainto_tsquery('simple', $2)
               OR (i.id IS NOT NULL AND to_tsvector('french', concat_ws(' ', i.supplier_name, i.invoice_number)) @@ search.query))
           ORDER BY e.occurred_on DESC, e.created_at DESC LIMIT ${MAX_RESULTS}`,
          [workspaceId, query, minCents, maxCents, dateFrom, dateTo],
        );
        entries = matches.rows.map((row) => ({ type: "entry", ...row, amountCents: safeCents(String(row.amountCents)) }));
      }

      return {
        invoices: invoices.rows.map((row) => ({ ...row, type: "invoice", amountCents: safeCents(String(row.amountCents)) })),
        entries,
      };
    });
    return json(result);
  } catch (error) { return errorResponse(error); }
}

function parseOptionalAmount(value: string | null, label: string) {
  if (value === null || value.trim() === "") return null;
  if (value.length > 32) throw new LedgerRequestError(`${label} invalide.`, 422);
  try { const cents = parseEuroToCents(value); if (cents < 0) throw new Error(); return cents; }
  catch { throw new LedgerRequestError(`${label} invalide.`, 422); }
}
function optionalDate(value: string | null) {
  if (!value) return null;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) throw new LedgerRequestError("Date de recherche invalide.", 422);
  const date = new Date(`${value}T00:00:00.000Z`);
  if (!Number.isFinite(date.getTime()) || date.toISOString().slice(0, 10) !== value) throw new LedgerRequestError("Date de recherche invalide.", 422);
  return value;
}
function safeCents(value: string) {
  const cents = Number(value);
  if (!Number.isSafeInteger(cents) || cents < 0) throw new Error("Stored search amount is outside the supported range.");
  return cents;
}
function json(value: unknown, status = 200) { return Response.json(value, { status, headers: { "Cache-Control": "private, no-store" } }); }
function errorResponse(error: unknown) {
  if (error instanceof LedgerRequestError) return json({ error: error.message }, error.status);
  if (error instanceof RequestAuthorizationError) return json({ error: error.message }, error.status);
  if (error instanceof AccessConfigurationError) return json({ error: "Authentication is not configured." }, 503);
  console.error("Private search request failed.");
  return json({ error: "La recherche est indisponible." }, 503);
}
