import { logFailure } from "@/server/http/log-failure";
import { AccessConfigurationError } from "@/server/auth/cloudflare-access";
import { RequestAuthorizationError, withAuthenticatedActor } from "@/server/auth/authenticated-actor";
import { parseEuroToCents } from "../../../../../packages/domain/src/money.js";
import { parseSearchQuery, searchExcerpt } from "../../../../../packages/domain/src/search.js";
import { termsSql } from "@/server/ledger/search-sql";
import { isUuid, LedgerRequestError, requireOwnedWorkspace } from "@/server/ledger/repository";

export const runtime = "nodejs";
const MAX_QUERY_LENGTH = 120;
const MAX_RESULTS = 50;
const MAX_EXCERPT_SOURCE = 100_000;

export async function GET(request: Request) {
  try {
    const params = new URL(request.url).searchParams;
    const query = params.get("q")?.trim() ?? "";
    const workspaceParam = params.get("workspaceId");
    const projectParam = params.get("projectId");
    if (query.length > MAX_QUERY_LENGTH || query.includes("\0")) throw new LedgerRequestError("La recherche accepte 120 caractères au maximum.", 422);
    const terms = parseSearchQuery(query);
    if (!isUuid(workspaceParam) && !isUuid(projectParam)) throw new LedgerRequestError("Choisissez un espace ou un chantier accessible.", 422);
    const minCents = parseOptionalAmount(params.get("min"), "Montant minimum");
    const maxCents = parseOptionalAmount(params.get("max"), "Montant maximum");
    if (minCents !== null && maxCents !== null && minCents > maxCents) throw new LedgerRequestError("Le montant minimum dépasse le montant maximum.", 422);
    if (query.length < 2 ? minCents === null && maxCents === null : terms.length === 0) {
      throw new LedgerRequestError("Saisissez au moins deux lettres ou chiffres, ou un montant.", 422);
    }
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

      const invoiceParams: unknown[] = [workspaceId, projectId, minCents, maxCents, dateFrom, dateTo];
      const invoices = await client.query(
        `WITH latest_ocr AS (
           SELECT DISTINCT ON (workspace_id, invoice_id) workspace_id, invoice_id, recognized_text, folded_text, status
           FROM app.invoice_extraction_run
           WHERE workspace_id = $1 AND status IN ('completed', 'needs_review')
           ORDER BY workspace_id, invoice_id, created_at DESC, id DESC
         )
         SELECT i.id AS "invoiceId", i.supplier_name AS "supplierName", i.invoice_number AS "invoiceNumber",
                i.invoice_date::text AS "invoiceDate", i.invoice_total_cents::text AS "amountCents",
                extract(year FROM COALESCE(i.invoice_date, i.created_at::date))::int AS year,
                i.invoice_document_id AS "documentId", sd.original_filename AS "filename",
                b.label AS "buildingLabel", b.address_line1 AS "addressLine1", b.postal_code AS "postalCode", b.locality,
                u.unit_ref AS "unitRef", p.id AS "projectId", p.name AS "projectName", o.status AS "ocrStatus",
                left(o.recognized_text, ${MAX_EXCERPT_SOURCE}) AS "ocrText", COALESCE(lines.descriptions, '{}') AS "lineDescriptions"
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
         LEFT JOIN LATERAL (
           SELECT array_agg(li.description ORDER BY li.line_number) AS descriptions, array_agg(li.line_total_cents) AS totals
           FROM app.invoice_line_item li WHERE li.workspace_id = i.workspace_id AND li.invoice_id = i.id
         ) lines ON true
         -- OFFSET 0 keeps the folded text from being computed again for each word.
         CROSS JOIN LATERAL (SELECT app_private.fold_text(concat_ws(' ', i.supplier_name, i.invoice_number, b.label, b.address_line1, b.postal_code, b.locality,
           u.unit_ref, p.name, sd.original_filename, array_to_string(lines.descriptions, ' '))) || COALESCE(o.folded_text, '') AS folded OFFSET 0) text
         WHERE i.workspace_id = $1 AND i.deleted_at IS NULL
           AND ($2::uuid IS NULL OR EXISTS (
             SELECT 1 FROM app.project_document pd WHERE pd.workspace_id = i.workspace_id
               AND pd.document_id = i.invoice_document_id AND pd.project_id = $2
           ))
           AND i.invoice_total_cents >= COALESCE($3::bigint, 0)
           AND i.invoice_total_cents <= COALESCE($4::bigint, 9223372036854775807)
           AND (i.invoice_date IS NULL OR ($5::date IS NULL OR i.invoice_date >= $5::date))
           AND (i.invoice_date IS NULL OR ($6::date IS NULL OR i.invoice_date <= $6::date))
           AND ${termsSql(terms, invoiceParams, "text.folded", (amount) => `i.invoice_total_cents = ${amount} OR ${amount} = ANY (lines.totals)`)}
         ORDER BY i.invoice_date DESC NULLS LAST, i.created_at DESC, i.id
         LIMIT ${MAX_RESULTS}`,
        invoiceParams,
      );

      let entries: Array<Record<string, unknown>> = [];
      if (ownerAccess) {
        const entryParams: unknown[] = [workspaceId, projectId, minCents, maxCents, dateFrom, dateTo];
        const matches = await client.query(
          `SELECT e.id AS "entryId", e.external_reference AS "entryReference", e.tax_year::int AS year, e.occurred_on::text AS "occurredOn",
                  e.entry_type AS "entryType", e.description, e.amount_cents::text AS "amountCents",
                  e.review_status AS "reviewStatus", b.label AS "buildingLabel", b.address_line1 AS "addressLine1",
                  u.unit_ref AS "unitRef", i.id AS "invoiceId", docs.ids[1] AS "documentId", docs.names[1] AS "filename"
           FROM app.financial_entry e
           JOIN app.building_address b ON b.workspace_id = e.workspace_id AND b.id = e.building_id
           LEFT JOIN app.unit u ON u.workspace_id = e.workspace_id AND u.id = e.unit_id
           LEFT JOIN app.category c ON c.workspace_id = e.workspace_id AND c.code = e.category_code_snapshot AND c.entry_type = e.entry_type AND c.active
           LEFT JOIN app.invoice_payment ip ON ip.workspace_id = e.workspace_id AND ip.financial_entry_id = e.id
           LEFT JOIN app.supplier_invoice i ON i.workspace_id = ip.workspace_id AND i.id = ip.invoice_id
           LEFT JOIN LATERAL (
             SELECT array_agg(sd.id ORDER BY sd.created_at) AS ids, array_agg(sd.original_filename ORDER BY sd.created_at) AS names
             FROM app.entry_document ed
             JOIN app.stored_document sd ON sd.workspace_id = ed.workspace_id AND sd.id = ed.document_id
             WHERE ed.workspace_id = e.workspace_id AND ed.entry_id = e.id
           ) docs ON true
           LEFT JOIN LATERAL (
             SELECT string_agg(concat_ws(' ', a.category_code_snapshot, ac.label), ' ') AS names, array_agg(a.amount_cents) AS amounts
             FROM app.financial_entry_allocation a
             LEFT JOIN app.category ac ON ac.workspace_id = a.workspace_id AND ac.id = a.category_id
             WHERE a.workspace_id = e.workspace_id AND a.entry_id = e.id
           ) parts ON true
           CROSS JOIN LATERAL (SELECT app_private.fold_text(concat_ws(' ', e.description, e.category_code_snapshot, c.label, parts.names, b.label, b.address_line1,
             b.postal_code, b.locality, u.unit_ref, i.supplier_name, i.invoice_number, array_to_string(docs.names, ' '))) AS folded OFFSET 0) text
           WHERE e.workspace_id = $1 AND e.archived_at IS NULL
             AND ($2::uuid IS NULL
               OR EXISTS (SELECT 1 FROM app.project_movement m WHERE m.workspace_id = e.workspace_id AND m.project_id = $2
                 AND (m.financial_entry_id = e.id OR m.invoice_payment_id = ip.id))
               OR EXISTS (SELECT 1 FROM app.project_document pd WHERE pd.workspace_id = e.workspace_id AND pd.project_id = $2
                 AND pd.document_id = ANY (docs.ids)))
             AND e.amount_cents >= COALESCE($3::bigint, 0) AND e.amount_cents <= COALESCE($4::bigint, 9223372036854775807)
             AND ($5::date IS NULL OR e.occurred_on >= $5::date) AND ($6::date IS NULL OR e.occurred_on <= $6::date)
             AND ${termsSql(terms, entryParams, "text.folded", (amount) => `e.amount_cents = ${amount} OR ${amount} = ANY (parts.amounts)`)}
           ORDER BY e.occurred_on DESC, e.created_at DESC LIMIT ${MAX_RESULTS}`,
          entryParams,
        );
        entries = matches.rows.map((row) => ({ type: "entry", ...row, amountCents: safeCents(String(row.amountCents)) }));
      }

      return {
        invoices: invoices.rows.map(({ ocrText, lineDescriptions, ...row }) => ({
          ...row, type: "invoice", amountCents: safeCents(String(row.amountCents)),
          excerpt: [...lineDescriptions as string[], ocrText as string | null ?? ""].map((text) => searchExcerpt(text, terms)).find(Boolean) ?? null,
        })),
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
  logFailure("Private search request failed.", error);
  return json({ error: "La recherche est indisponible." }, 503);
}
