"use client";

import { useEffect, useRef, useState } from "react";
import { useRefreshOnReturn } from "../use-refresh-on-return";
import type { ChangeEvent, FormEvent } from "react";
import { parseAnnualLedgerCsv, serializeAnnualLedgerCsv } from "../../../../packages/domain/src/annual-csv.js";
import { formatEuroCents, parseEuroToCents } from "../../../../packages/domain/src/money.js";
import { extractInvoiceLocally, extractInvoiceWithLiteLLM, invoiceOcrNeedsSecondPass, type InvoiceOcrResult } from "../chantiers/invoice-ocr";

type Preview = ReturnType<typeof parseAnnualLedgerCsv>;
type Attachment = { id: string; originalFilename: string; invoiceId?: string | null; projectId?: string | null };
type Entry = Preview["rows"][number] & { documents?: Attachment[]; categoryLabel?: string | null; linkedInvoicePayment?: boolean; linkedProjectMovement?: boolean; archivedAt?: string | null };
type Category = { code: string; label: string; entryType: "income" | "expense" };
type TaxProfile = { id: string; rentalType: "unfurnished" | "furnished" | "other"; taxRegime: string; status: "draft" | "needs_review" | "confirmed"; effectiveYear: number; confirmedAt: string | null };
type AccountingInvoiceLine = { id: string; lineNumber: number; description: string; quantity: string | null; unit: string | null; unitPriceCents: number | null; amountBasis: "before_tax" | "after_tax" | "unknown"; taxRateBasisPoints: number | null; taxAmountCents: number | null; lineTotalCents: number | null; sourcePage: number | null; confidence: number | null; source: "native_pdf_text" | "local_ocr" | "litellm" | null; reviewStatus: "needs_review" | "confirmed" | "excluded" };
type AccountingInvoice = { id: string; supplierName: string; invoiceNumber: string | null; invoiceDate: string | null; totalCents: number; paidCents: number; buildingId: string; unitId: string | null; unitRef: string | null; documentId: string; filename: string; reviewStatus: string; projectId: string | null; projectName: string | null; ocrText: string | null; ocrLines: AccountingInvoiceLine[] };
type DeletedAccountingInvoice = { id: string; supplierName: string; invoiceNumber: string | null; invoiceDate: string | null; totalCents: number; documentId: string; filename: string; deletedAt: string; buildingLabel: string };
type Session = {
  email: string;
  workspaces: Array<{ workspace_id: string; workspace_name: string; role: "owner" | "administrator" }>;
  projects: Array<{ project_id: string; workspace_id: string; building_id: string; project_name: string; status: string }>;
  buildings: Array<{
    workspace_id: string;
    building_id: string;
    building_label: string;
    active: boolean;
    address_line1: string;
    postal_code: string;
    locality: string;
    units: Array<{ id: string; reference: string; description: string | null; active: boolean }>;
  }>;
};
const MAX_CSV_BYTES = 2 * 1024 * 1024;
function localToday() {
  const date = new Date();
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
}

function centsInput(value: number | null) {
  return value === null ? "" : `${Math.floor(value / 100)},${String(value % 100).padStart(2, "0")}`;
}

async function fetchLedgerEntries(workspaceId: string, year: string, signal?: AbortSignal, archived = false): Promise<Entry[]> {
  const response = await fetch(`/api/accounting/entries?workspaceId=${encodeURIComponent(workspaceId)}&year=${encodeURIComponent(year)}${archived ? "&archived=true" : ""}`, {
    cache: "no-store",
    signal,
  });
  const body = await response.json();
  if (!response.ok) throw new Error(body.error || "Impossible de charger le registre.");
  return body as Entry[];
}

async function fetchAccountingInvoices(workspaceId: string, year: string, signal?: AbortSignal): Promise<AccountingInvoice[]> {
  const response = await fetch(`/api/accounting/invoices?workspaceId=${encodeURIComponent(workspaceId)}&year=${encodeURIComponent(year)}`, { cache: "no-store", signal });
  const body = await response.json();
  if (!response.ok) throw new Error(body.error || "Impossible de charger les factures.");
  return body as AccountingInvoice[];
}

async function fetchDeletedAccountingInvoices(workspaceId: string, signal?: AbortSignal): Promise<DeletedAccountingInvoice[]> {
  const response = await fetch(`/api/accounting/invoices/deleted?workspaceId=${encodeURIComponent(workspaceId)}`, { cache: "no-store", signal });
  const body = await response.json();
  if (!response.ok) throw new Error(body.error || "Impossible de charger les factures supprimées.");
  return body as DeletedAccountingInvoice[];
}

async function postJson(url: string, method: string, body: unknown) {
  const response = await fetch(url, {
    method,
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
    cache: "no-store",
  });
  const result = await response.json();
  if (!response.ok) throw new Error(result.error || "La requête n’a pas abouti.");
  return result;
}

type LinkSource = { documentId: string; buildingId?: string | null; invoiceId?: string | null; entryRef?: string; projectId?: string | null };
type LinkOptions = { projects: Session["projects"]; busy: boolean; submit: (source: LinkSource, project: string) => void };

function ProjectLink({ source, options }: { source: LinkSource; options: LinkOptions }) {
  const projects = options.projects.filter((p) => p.building_id === source.buildingId && p.status === "active");
  if (source.projectId) return <div><a href={`/chantiers?projectId=${encodeURIComponent(source.projectId)}`}>
    {options.projects.find((p) => p.project_id === source.projectId)?.project_name ?? "Voir le chantier"}
  </a></div>;
  if (!projects.length) return <small>Aucun chantier actif pour ce bien.</small>;
  return <details>
    <summary>Rattacher au chantier</summary>
    <form className="ledger-bar" onSubmit={(event) => {
      event.preventDefault();
      options.submit(source, String(new FormData(event.currentTarget).get("projectId")));
    }}>
      <label>Chantier destinataire<select name="projectId" required defaultValue="" disabled={options.busy}>
        <option value="">Choisir un chantier</option>
        {projects.map((p) => <option key={p.project_id} value={p.project_id}>{p.project_name}</option>)}
      </select></label>
      <p>{source.invoiceId
        ? "Les membres du chantier verront la facture, son OCR et ses paiements passés et futurs. Aucune dépense ne sera créée en double."
        : "Les membres du chantier verront ce justificatif. Aucun mouvement ne sera créé."}</p>
      <button disabled={options.busy}>Confirmer le partage</button>
    </form>
  </details>;
}

function EntryTable({ rows, edit, remove, restore, attach, categories, assignCategory, review, busy, links }: {
  links?: LinkOptions;
  rows: Entry[]; edit?: (row: Entry) => void; remove?: (id: string) => void; restore?: (id: string) => void;
  attach?: (row: Entry, file: File) => void; categories?: Category[];
  assignCategory?: (row: Entry, code: string | null) => void;
  review?: (row: Entry, status: "needs_review" | "confirmed" | "excluded") => void;
  busy?: boolean;
}) {
  const hasActions = Boolean(remove || restore);
  return (
    <div className="ledger-table" tabIndex={0} role="region" aria-label={hasActions ? "Écritures du registre" : "Écritures à importer"}>
      <table>
        <thead><tr><th scope="col">Date</th><th scope="col">Libellé</th><th scope="col">Type</th><th scope="col">Catégorie</th><th scope="col">Revue</th><th scope="col">Total payé</th><th scope="col">Part administrative</th><th scope="col">Frais annexes internes</th>{hasActions && <><th scope="col">Fichier(s)</th><th scope="col">Action</th></>}</tr></thead>
        <tbody>{rows.map((row) => (
          <tr key={row.id}>
            <td>{row.occurredOn}</td><td>{row.description || "Sans libellé"}</td>
            <td>{row.entryType === "income" ? "Recette" : "Dépense"}</td>
            <td>{assignCategory && categories ? <select aria-label={`Catégorie de ${row.description || row.id}`} value={row.categoryCode ?? ""} disabled={busy} onChange={(event) => assignCategory(row, event.target.value || null)}>
              <option value="">Non classée</option>
              {!categories.some((category) => category.code === row.categoryCode && category.entryType === row.entryType) && row.categoryCode && <option value={row.categoryCode}>{row.categoryCode} (à remplacer)</option>}
              {categories.filter((category) => category.entryType === row.entryType).map((category) => <option key={category.code} value={category.code}>{category.label}</option>)}
            </select> : row.categoryLabel ?? categories?.find((category) => category.code === row.categoryCode && category.entryType === row.entryType)?.label ?? row.categoryCode ?? "—"}</td>
            <td>{reviewStatusLabel(row.reviewStatus)}{row.linkedProjectMovement && <span> · Gérée depuis le chantier</span>}</td><td>{formatEuroCents(row.amountCents!)}</td>
            <td>{formatEuroCents(row.administrativeAmountCents ?? row.amountCents!)}</td>
            <td>{formatEuroCents(row.internalOnlyCents ?? 0)}</td>
            {hasActions && <td>
              {(row.documents ?? []).map((file: Attachment) => <div key={file.id}><a href={`/api/documents/${encodeURIComponent(file.id)}`} target="_blank" rel="noreferrer">{file.originalFilename}</a>
                {links && <ProjectLink options={links} source={{ documentId: file.id, buildingId: row.buildingRef, invoiceId: file.invoiceId, entryRef: row.id, projectId: file.projectId }} />}
              </div>)}
              {attach && <label>Ajouter une facture ou un justificatif<input type="file" accept="application/pdf,image/jpeg,image/png,image/webp" onChange={(event) => {
                const file = event.currentTarget.files?.[0];
                event.currentTarget.value = "";
                if (file) attach(row, file);
              }} /></label>}
            </td>}
            {hasActions && <td className="ledger-actions">
              {row.archivedAt && restore && <button type="button" disabled={busy} aria-label={`Restaurer l’écriture : ${row.description || row.id}`} onClick={() => restore(row.id)}>Restaurer</button>}
              {!row.archivedAt && edit && !row.linkedInvoicePayment && !row.linkedProjectMovement && <button type="button" disabled={busy} aria-label={`Modifier l’écriture : ${row.description || row.id}`} onClick={() => edit(row)}>Modifier</button>}
              {!row.archivedAt && review && <>
                {row.reviewStatus !== "confirmed" && <button type="button" disabled={busy || !row.categoryCode} aria-label={`Confirmer la revue : ${row.description || row.id}`} onClick={() => review(row, "confirmed")}>Confirmer</button>}
                {row.reviewStatus !== "excluded" && <button type="button" disabled={busy} aria-label={`Exclure : ${row.description || row.id}`} onClick={() => review(row, "excluded")}>Exclure</button>}
                {row.reviewStatus !== "needs_review" && <button type="button" disabled={busy} aria-label={`Rouvrir la revue : ${row.description || row.id}`} onClick={() => review(row, "needs_review")}>À vérifier</button>}
              </>}
              {!row.archivedAt && !row.linkedInvoicePayment && !row.linkedProjectMovement && remove && <button type="button" disabled={busy} aria-label={`Archiver l’écriture : ${row.description || row.id}`} onClick={() => {
                if (window.confirm(`Archiver l’écriture du ${row.occurredOn} « ${row.description || "Sans libellé"} » de ${formatEuroCents(row.amountCents!)} ? Elle pourra être restaurée.`)) remove(row.id);
              }}>Archiver</button>}
            </td>}
          </tr>
        ))}</tbody>
      </table>
    </div>
  );
}

function reviewStatusLabel(status: string) {
  return ({ needs_review: "À vérifier", draft: "Brouillon", confirmed: "Revue confirmée", excluded: "Exclue" } as Record<string, string>)[status] ?? status;
}

export default function AnnualLedger({ initialYear }: { initialYear: number }) {
  const revision = useRefreshOnReturn();
  const initialized = useRef(false);
  const [year, setYear] = useState(String(initialYear));
  const [entries, setEntries] = useState<Entry[]>([]);
  const [archivedEntries, setArchivedEntries] = useState<Entry[]>([]);
  const [showArchived, setShowArchived] = useState(false);
  const [invoices, setInvoices] = useState<AccountingInvoice[]>([]);
  const [deletedInvoicesState, setDeletedInvoicesState] = useState<{ workspaceId: string; invoices: DeletedAccountingInvoice[] } | null>(null);
  const [invoiceFields, setInvoiceFields] = useState({ supplierName: "", invoiceNumber: "", invoiceDate: "", total: "" });
  const [invoiceOcr, setInvoiceOcr] = useState<InvoiceOcrResult | null>(null);
  const [selectedAccountingInvoiceFile, setSelectedAccountingInvoiceFile] = useState<File | null>(null);
  const [invoiceOcrProgress, setInvoiceOcrProgress] = useState("");
  const [invoiceOcrBusy, setInvoiceOcrBusy] = useState(false);
  const [categories, setCategories] = useState<Category[]>([]);
  const [taxProfile, setTaxProfile] = useState<TaxProfile | null>(null);
  const [taxProfileLoadedKey, setTaxProfileLoadedKey] = useState("");
  const [session, setSession] = useState<Session | null>(null);
  const [workspaceId, setWorkspaceId] = useState("");
  const [buildingId, setBuildingId] = useState("");
  const [unitRef, setUnitRef] = useState("");
  const [loadingEntries, setLoadingEntries] = useState(true);
  const [saving, setSaving] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [invoiceBusy, setInvoiceBusy] = useState(false);
  const [sessionReady, setSessionReady] = useState(false);
  const [editing, setEditing] = useState<Entry | null>(null);
  const [entryType, setEntryType] = useState<"income" | "expense">("expense");
  const [entryCategoryCode, setEntryCategoryCode] = useState("");
  const [preview, setPreview] = useState<Preview | null>(null);
  const [csvText, setCsvText] = useState("");
  const [reading, setReading] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [amountText, setAmountText] = useState("");
  const [administrativeShareCents, setAdministrativeShareCents] = useState(0);
  const [shareManuallySet, setShareManuallySet] = useState(false);
  const readId = useRef(0);
  const formId = useRef(0);
  const invoicePaymentAttempts = useRef(new Map<string, { fingerprint: string; key: string }>());
  const invoiceCreateAttempts = useRef(new Map<string, { fingerprint: string; key: string }>());
  const validYear = /^\d{4}$/.test(year) && Number(year) >= 1900 && Number(year) <= 2200;
  const workspaceBuildings = session?.buildings.filter((building) => building.workspace_id === workspaceId && building.active) ?? [];
  const selectedBuilding = workspaceBuildings.find((building) => building.building_id === buildingId);
  const selectedUnitId = selectedBuilding?.units.find((unit) => unit.active && unit.reference === unitRef)?.id ?? "";
  const deletedInvoices = deletedInvoicesState?.workspaceId === workspaceId ? deletedInvoicesState.invoices : [];
  const taxProfileKey = `${workspaceId}-${buildingId}-${selectedUnitId || "building"}-${year}`;
  const currentTaxProfile = taxProfileLoadedKey === taxProfileKey ? taxProfile : null;
  const loadingTaxProfile = Boolean(sessionReady && workspaceId && buildingId && validYear && taxProfileLoadedKey !== taxProfileKey);
  const rows = entries.filter((row) => row.taxYear === Number(year));
  const ids = new Set(entries.map((row) => row.id));
  const conflicts = preview?.rows.filter((row) => ids.has(row.id)) ?? [];
  let totalCents = 0;
  try { totalCents = parseEuroToCents(amountText); } catch { totalCents = 0; }
  const safeAdministrativeShare = Math.min(administrativeShareCents, totalCents);
  const internalShareCents = totalCents - safeAdministrativeShare;

  useEffect(() => {
    let active = true;
    fetch("/api/auth/session", { cache: "no-store" })
      .then(async (response) => {
        const body = await response.json();
        if (!response.ok) throw new Error(body.error || "Impossible de charger la session.");
        return body as Session;
      })
      .then((data) => {
        if (!active) return;
        setSession(data);
        if (initialized.current) return;
        initialized.current = true;
        const initialWorkspace = data.workspaces[0]?.workspace_id ?? "";
        setWorkspaceId(initialWorkspace);
        setLoadingEntries(Boolean(initialWorkspace));
        setBuildingId(data.buildings.find((building) => building.workspace_id === initialWorkspace && building.active)?.building_id ?? "");
      })
      .catch((cause: unknown) => {
        if (active) setError(cause instanceof Error ? cause.message : "Impossible de charger la session.");
      })
      .finally(() => { if (active) setSessionReady(true); });
    return () => { active = false; };
  }, [revision]);

  useEffect(() => {
    if (!sessionReady || !workspaceId || !validYear) return;
    const controller = new AbortController();
    fetchLedgerEntries(workspaceId, year, controller.signal)
      .then((data) => { setEntries(data); setError(""); })
      .catch((cause: unknown) => {
        if (!controller.signal.aborted) setError(cause instanceof Error ? cause.message : "Impossible de charger le registre.");
      })
      .finally(() => { if (!controller.signal.aborted) setLoadingEntries(false); });
    return () => controller.abort();
  }, [sessionReady, workspaceId, year, validYear, revision]);

  useEffect(() => {
    if (!sessionReady || !workspaceId) return;
    const controller = new AbortController();
    fetchDeletedAccountingInvoices(workspaceId, controller.signal)
      .then((data) => setDeletedInvoicesState({ workspaceId, invoices: data }))
      .catch((cause: unknown) => {
        if (!controller.signal.aborted) setError(cause instanceof Error ? cause.message : "Impossible de charger les factures supprimées.");
      });
    return () => controller.abort();
  }, [sessionReady, workspaceId, revision]);

  useEffect(() => {
    if (!showArchived || !sessionReady || !workspaceId || !validYear) return;
    const controller = new AbortController();
    fetchLedgerEntries(workspaceId, year, controller.signal, true)
      .then(setArchivedEntries)
      .catch((cause: unknown) => {
        if (!controller.signal.aborted) setError(cause instanceof Error ? cause.message : "Impossible de charger les écritures archivées.");
      });
    return () => controller.abort();
  }, [sessionReady, showArchived, workspaceId, year, validYear]);

  useEffect(() => {
    if (!sessionReady || !workspaceId || !validYear) return;
    const controller = new AbortController();
    fetchAccountingInvoices(workspaceId, year, controller.signal)
      .then((data) => { setInvoices(data); })
      .catch((cause: unknown) => {
        if (!controller.signal.aborted) setError(cause instanceof Error ? cause.message : "Impossible de charger les factures.");
      });
    return () => controller.abort();
  }, [sessionReady, workspaceId, year, validYear, revision]);

  useEffect(() => {
    if (!sessionReady || !workspaceId) return;
    let active = true;
    fetch(`/api/accounting/categories?workspaceId=${encodeURIComponent(workspaceId)}`, { cache: "no-store" })
      .then(async (response) => {
        const body = await response.json();
        if (!response.ok) throw new Error(body.error || "Impossible de charger les catégories.");
        return body as Category[];
      })
      .then((result) => { if (active) setCategories(result); })
      .catch((cause: unknown) => { if (active) setError(cause instanceof Error ? cause.message : "Catégories indisponibles."); });
    return () => { active = false; };
  }, [sessionReady, workspaceId]);

  useEffect(() => {
    if (!sessionReady || !workspaceId || !buildingId || !validYear) return;
    const controller = new AbortController();
    const params = new URLSearchParams({ workspaceId, buildingId, year });
    if (selectedUnitId) params.set("unitId", selectedUnitId);
    fetch(`/api/accounting/tax-profiles?${params}`, { cache: "no-store", signal: controller.signal })
      .then(async (response) => {
        const body = await response.json();
        if (!response.ok) throw new Error(body.error || "Impossible de charger le profil fiscal.");
        return body as TaxProfile | null;
      })
      .then((result) => {
        if (!controller.signal.aborted) {
          setTaxProfile(result);
          setTaxProfileLoadedKey(taxProfileKey);
        }
      })
      .catch((cause: unknown) => {
        if (!controller.signal.aborted) {
          setError(cause instanceof Error ? cause.message : "Profil fiscal indisponible.");
          setTaxProfileLoadedKey(taxProfileKey);
        }
      });
    return () => controller.abort();
  }, [sessionReady, workspaceId, buildingId, selectedUnitId, year, validYear, taxProfileKey]);

  function selectYear(event: ChangeEvent<HTMLInputElement>) {
    readId.current += 1;
    setYear(event.target.value);
    setLoadingEntries(/^\d{4}$/.test(event.target.value) && Number(event.target.value) >= 1900 && Number(event.target.value) <= 2200);
    setEntries([]);
    setEditing(null);
    setEntryType("expense");
    setEntryCategoryCode("");
    setPreview(null);
    setCsvText("");
    setReading(false);
    setError("");
    setMessage("");
    setAmountText("");
    setAdministrativeShareCents(0);
    setShareManuallySet(false);
  }

  function selectWorkspace(nextWorkspaceId: string) {
    const nextBuildingId = session?.buildings.find((building) => building.workspace_id === nextWorkspaceId && building.active)?.building_id ?? "";
    setWorkspaceId(nextWorkspaceId);
    setLoadingEntries(Boolean(nextWorkspaceId));
    setEntries([]);
    setCategories([]);
    setBuildingId(nextBuildingId);
    setUnitRef("");
    setEditing(null);
    setEntryType("expense");
    setEntryCategoryCode("");
    setPreview(null);
    setCsvText("");
    setError("");
    setMessage("");
  }

  function selectBuilding(nextBuildingId: string) {
    setBuildingId(nextBuildingId);
    setUnitRef("");
    if (editing) setEditing({ ...editing, buildingRef: nextBuildingId, unitRef: null });
  }

  async function loadCsv(event: ChangeEvent<HTMLInputElement>) {
    const file = event.currentTarget.files?.[0];
    event.currentTarget.value = "";
    if (!file || !validYear) return;
    const operation = ++readId.current;
    setPreview(null);
    setReading(false);
    setError("");
    setMessage("");
    if (file.size > MAX_CSV_BYTES) {
      setError("Le fichier doit faire au plus 2 Mio.");
      return;
    }

    setReading(true);
    try {
      const content = new TextDecoder("utf-8", { fatal: true }).decode(await file.arrayBuffer());
      if (operation === readId.current) {
        setCsvText(content);
        setPreview(parseAnnualLedgerCsv(content, { expectedTaxYear: Number(year) }));
      }
    } catch {
      if (operation === readId.current) setError("Impossible de lire ce fichier. Vérifiez qu’il est encodé en UTF-8.");
    } finally {
      if (operation === readId.current) setReading(false);
    }
  }

  async function acceptPreview() {
    if (!preview?.canImport || !preview.rows.length || conflicts.length || !validYear || !workspaceId || !buildingId) return;
    setReading(true);
    setError("");
    setMessage("");
    try {
      const result = await postJson("/api/accounting/import", "POST", {
        workspaceId,
        defaultBuildingId: buildingId,
        year: Number(year),
        csv: csvText,
      });
      const latest = await fetchLedgerEntries(workspaceId, year);
      setEntries(latest);
      setMessage(`${result.imported} écriture(s) enregistrée(s) dans le registre.`);
      setPreview(null);
      setCsvText("");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Import impossible.");
    } finally {
      setReading(false);
    }
  }

  async function saveEntry(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!validYear || !workspaceId || !buildingId) return;
    setError("");
    setMessage("");
    const form = event.currentTarget;
    const data = new FormData(form);
    const occurredOn = String(data.get("date"));
    if (occurredOn.slice(0, 4) !== year) {
      setError("Choisissez une date de paiement ou d’encaissement dans l’année affichée.");
      return;
    }
    let amountCents: number;
    try {
      amountCents = parseEuroToCents(String(data.get("amount")));
      if (amountCents === 0) throw new RangeError();
      if (safeAdministrativeShare > amountCents) throw new RangeError();
    } catch {
      setError("Saisissez un montant positif avec au plus deux décimales, par exemple 125,50.");
      return;
    }
    const description = String(data.get("description")).trim();
    if (!description) {
      setError("Saisissez un libellé.");
      return;
    }
    const id = editing?.id ?? (globalThis.crypto?.randomUUID?.() ?? `manual-${Date.now()}-${++formId.current}`);
    const entry: Entry = {
      id, taxYear: Number(year), occurredOn, entryType: String(data.get("type")),
      amountCents, administrativeAmountCents: safeAdministrativeShare,
      internalOnlyCents: amountCents - safeAdministrativeShare,
      description, currency: "EUR", categoryCode: entryCategoryCode || null,
      buildingRef: buildingId, unitRef: unitRef || null,
      documentRef: editing?.documentRef ?? null, reviewStatus: "needs_review",
      sourceReviewStatus: editing?.sourceReviewStatus ?? "needs_review",
    };
    setSaving(true);
    try {
      await postJson("/api/accounting/entries", editing ? "PATCH" : "POST", { workspaceId, entry });
      setEntries(await fetchLedgerEntries(workspaceId, year));
      setMessage(editing ? "Écriture modifiée." : "Écriture enregistrée.");
      setEditing(null);
      setEntryCategoryCode("");
      setEntryType("expense");
      setUnitRef("");
      form.reset();
      setAmountText("");
      setAdministrativeShareCents(0);
      setShareManuallySet(false);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Enregistrement impossible.");
    } finally {
      setSaving(false);
    }
  }

  function download() {
    setError("");
    setMessage("");
    try {
      const csv = serializeAnnualLedgerCsv(Number(year), rows);
      const url = URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8" }));
      const anchor = document.createElement("a");
      anchor.href = url;
      anchor.download = `registre-${year}.csv`;
      anchor.click();
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch {
      setError("Export impossible. Vérifiez les champs de texte qui commencent par un signe de formule de tableur.");
    }
  }

  async function attachDocument(entry: Entry, file: File) {
    if (!workspaceId) return;
    setError("");
    setMessage("");
    if (file.size === 0 || file.size > 25 * 1024 * 1024) {
      setError("Le fichier doit contenir des données et faire au plus 25 Mio.");
      return;
    }
    setUploading(true);
    try {
      const response = await fetch("/api/documents", {
        method: "POST",
        headers: {
          "Content-Type": file.type || "application/octet-stream",
          "x-workspace-id": workspaceId,
          "x-entry-reference": entry.id,
          "x-document-filename": encodeURIComponent(file.name),
        },
        body: file,
        cache: "no-store",
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || "L’ajout du document a échoué.");
      setEntries(await fetchLedgerEntries(workspaceId, year));
      setMessage(`Document « ${result.originalFilename} » ajouté à l’écriture.`);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "L’ajout du document a échoué.");
    } finally {
      setUploading(false);
    }
  }

  async function readAccountingInvoice(file: File | null) {
    setSelectedAccountingInvoiceFile(file);
    setInvoiceOcr(null);
    if (!file) return;
    setInvoiceOcrBusy(true); setInvoiceOcrProgress("Préparation de l’OCR local…"); setError(""); setMessage("");
    try {
      const result = await extractInvoiceLocally(file, setInvoiceOcrProgress);
      setInvoiceOcr(result);
      setInvoiceFields({
        supplierName: result.supplierName,
        invoiceNumber: result.invoiceNumber,
        invoiceDate: result.invoiceDate,
        total: result.totalCents === null ? "" : formatEuroCents(result.totalCents),
      });
      setMessage(`OCR exécuté sur cet appareil. ${result.lines.length} ligne(s) détectée(s), à contrôler.`);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "La lecture OCR locale a échoué.");
    } finally {
      setInvoiceOcrBusy(false); setInvoiceOcrProgress("");
    }
  }

  async function retryAccountingInvoiceWithLiteLLM() {
    if (!selectedAccountingInvoiceFile || !workspaceId) return;
    setInvoiceOcrBusy(true); setInvoiceOcrProgress("Envoi explicite des pages au service LiteLLM configuré…"); setError(""); setMessage("");
    try {
      const result = await extractInvoiceWithLiteLLM(selectedAccountingInvoiceFile, workspaceId);
      const previous = invoiceOcr;
      const previousTotal = previous?.totalCents == null ? "" : formatEuroCents(previous.totalCents);
      const remoteTotal = result.totalCents === null ? "" : formatEuroCents(result.totalCents);
      setInvoiceOcr(result);
      setInvoiceFields((current) => ({
        supplierName: !current.supplierName || current.supplierName === previous?.supplierName ? result.supplierName || current.supplierName : current.supplierName,
        invoiceNumber: !current.invoiceNumber || current.invoiceNumber === previous?.invoiceNumber ? result.invoiceNumber || current.invoiceNumber : current.invoiceNumber,
        invoiceDate: !current.invoiceDate || current.invoiceDate === previous?.invoiceDate ? result.invoiceDate || current.invoiceDate : current.invoiceDate,
        total: !current.total || current.total === previousTotal ? remoteTotal || current.total : current.total,
      }));
      setMessage(`Propositions LiteLLM reçues. ${result.lines.length} ligne(s) à vérifier dans le document original.`);
    } catch (cause) { setError(cause instanceof Error ? cause.message : "L’analyse LiteLLM a échoué."); }
    finally { setInvoiceOcrBusy(false); setInvoiceOcrProgress(""); }
  }

  async function createAccountingInvoice(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!workspaceId || !buildingId) return;
    const form = event.currentTarget;
    const data = new FormData(form);
    const file = data.get("invoiceFile");
    let totalCents: number;
    try { totalCents = parseEuroToCents(String(data.get("invoiceTotal"))); if (totalCents <= 0) throw new RangeError(); }
    catch { setError("Saisissez un total de facture positif."); return; }
    if (!(file instanceof File) || !file.size) { setError("Choisissez le fichier de la facture."); return; }
    if (invoiceOcrBusy) { setError("Attendez la fin de la lecture OCR locale."); return; }
    setInvoiceBusy(true); setError(""); setMessage("");
    const invoiceInput = {
      workspaceId, buildingId,
      unitId: String(data.get("unitId") || ""),
      projectId: String(data.get("projectId") || ""),
      supplierName: String(data.get("supplierName")),
      invoiceNumber: String(data.get("invoiceNumber") || ""),
      invoiceDate: String(data.get("invoiceDate") || ""),
      totalCents,
      file: { name: file.name, size: file.size, lastModified: file.lastModified, type: file.type },
    };
    const fingerprint = JSON.stringify(invoiceInput);
    const storageKey = `compta:invoice-create:${workspaceId}:${buildingId}`;
    let previousAttempt = invoiceCreateAttempts.current.get(storageKey);
    if (!previousAttempt) {
      try {
        const saved = sessionStorage.getItem(storageKey);
        if (saved) previousAttempt = JSON.parse(saved) as { fingerprint: string; key: string };
      } catch { /* Storage can be disabled; the in-memory key still protects immediate retries. */ }
    }
    const idempotencyKey = previousAttempt?.fingerprint === fingerprint ? previousAttempt.key : crypto.randomUUID();
    invoiceCreateAttempts.current.set(storageKey, { fingerprint, key: idempotencyKey });
    try { sessionStorage.setItem(storageKey, JSON.stringify({ fingerprint, key: idempotencyKey })); } catch { /* The request still uses its in-memory key. */ }
    const payload = new FormData();
    payload.set("workspaceId", workspaceId);
    payload.set("buildingId", buildingId);
    payload.set("unitId", String(data.get("unitId") || ""));
    payload.set("projectId", String(data.get("projectId") || ""));
    payload.set("supplierName", String(data.get("supplierName")));
    payload.set("invoiceNumber", String(data.get("invoiceNumber") || ""));
    payload.set("invoiceDate", String(data.get("invoiceDate") || ""));
    payload.set("totalCents", String(totalCents));
    payload.set("idempotencyKey", idempotencyKey);
    payload.set("file", file, file.name);
    try {
      const response = await fetch("/api/accounting/invoices", { method: "POST", body: payload, cache: "no-store" });
      const result = await response.json() as { id: string; documentId: string; filename: string; error?: string };
      if (!response.ok) throw new Error(result.error || "L’ajout de la facture a échoué.");
      if (invoiceOcr) {
        await postJson(`/api/accounting/invoices/${encodeURIComponent(result.id)}/ocr`, "POST", {
          workspaceId,
          engine: invoiceOcr.engine,
          engineVersion: invoiceOcr.engineVersion,
          recognizedText: invoiceOcr.recognizedText,
          pageCount: invoiceOcr.pages.length,
          lines: invoiceOcr.lines.slice(0, 200),
          extractedFields: {
            supplierName: invoiceOcr.supplierName,
            invoiceNumber: invoiceOcr.invoiceNumber,
            invoiceDate: invoiceOcr.invoiceDate,
            totalCents: invoiceOcr.totalCents,
          },
          reviewedFields: {
            supplierName: String(data.get("supplierName")),
            invoiceNumber: String(data.get("invoiceNumber") || "") || null,
            invoiceDate: String(data.get("invoiceDate") || "") || null,
            totalCents,
          },
        });
      }
      setInvoices(await fetchAccountingInvoices(workspaceId, year));
      invoiceCreateAttempts.current.delete(storageKey);
      try { sessionStorage.removeItem(storageKey); } catch { /* Ignore unavailable browser storage. */ }
      form.reset();
      setInvoiceFields({ supplierName: "", invoiceNumber: "", invoiceDate: "", total: "" });
      setInvoiceOcr(null);
      setMessage("Facture enregistrée et document indexé. L’écriture comptable sera créée à la saisie du paiement réel.");
    } catch (cause) { setError(cause instanceof Error ? cause.message : "L’ajout de la facture a échoué."); }
    finally { setInvoiceBusy(false); }
  }

  async function saveAccountingInvoiceLine(event: FormEvent<HTMLFormElement>, invoice: AccountingInvoice, line: AccountingInvoiceLine) {
    event.preventDefault();
    if (!workspaceId) return;
    const data = new FormData(event.currentTarget);
    const euroField = (name: string) => {
      const value = String(data.get(name) || "").trim();
      return value ? parseEuroToCents(value) : null;
    };
    setInvoiceBusy(true); setError(""); setMessage("");
    try {
      await postJson(`/api/accounting/invoices/${encodeURIComponent(invoice.id)}/lines/${encodeURIComponent(line.id)}`, "PATCH", {
        workspaceId,
        description: String(data.get("description")),
        quantity: String(data.get("quantity")) || null,
        unit: String(data.get("unit")) || null,
        unitPriceCents: euroField("unitPrice"),
        amountBasis: String(data.get("amountBasis")),
        taxRateBasisPoints: String(data.get("taxRate")) === "" ? null : Math.round(Number(data.get("taxRate")) * 100),
        taxAmountCents: euroField("taxAmount"),
        lineTotalCents: euroField("lineTotal"),
        reviewStatus: String(data.get("reviewStatus")),
      });
      setInvoices(await fetchAccountingInvoices(workspaceId, year));
      setMessage("Ligne OCR mise à jour et revue enregistrée.");
    } catch (cause) { setError(cause instanceof Error ? cause.message : "La ligne OCR n’a pas pu être enregistrée."); }
    finally { setInvoiceBusy(false); }
  }

  const links: LinkOptions = {
    projects: (session?.projects ?? []).filter((p) => p.workspace_id === workspaceId),
    busy: invoiceBusy || saving || uploading,
    submit: async (source, projectId) => {
      setInvoiceBusy(true); setError(""); setMessage("");
      try {
        const result = await postJson(`/api/documents/${encodeURIComponent(source.documentId)}/project`, "POST", {
          workspaceId, projectId, ...(source.invoiceId ? { invoiceId: source.invoiceId } : { entryRef: source.entryRef }),
        });
        setMessage(source.invoiceId ? `Facture rattachée. Paiements repris : ${result.payments}.` : "Justificatif partagé sans créer de mouvement.");
        const [updated, ledger] = await Promise.all([fetchAccountingInvoices(workspaceId, year), fetchLedgerEntries(workspaceId, year)]);
        setInvoices(updated);
        setEntries(ledger);
      } catch (cause) {
        setError(cause instanceof Error ? cause.message : "Rattachement impossible.");
      } finally { setInvoiceBusy(false); }
    },
  };

  async function recordInvoicePayment(event: FormEvent<HTMLFormElement>, invoice: AccountingInvoice) {
    event.preventDefault();
    if (!workspaceId) return;
    const data = new FormData(event.currentTarget);
    let amountCents: number;
    try { amountCents = parseEuroToCents(String(data.get("paidAmount"))); if (amountCents <= 0) throw new RangeError(); }
    catch { setError("Saisissez un montant payé positif."); return; }
    setInvoiceBusy(true); setError(""); setMessage("");
    const paymentRequest = {
      workspaceId,
      paidOn: String(data.get("paidOn")),
      amountCents,
      paidBy: String(data.get("paidBy")),
      categoryCode: String(data.get("categoryCode") || "") || null,
    };
    const fingerprint = JSON.stringify(paymentRequest);
    const storageKey = `compta:invoice-payment:${invoice.id}`;
    let previousAttempt = invoicePaymentAttempts.current.get(invoice.id);
    if (!previousAttempt) {
      try {
        const saved = sessionStorage.getItem(storageKey);
        if (saved) previousAttempt = JSON.parse(saved) as { fingerprint: string; key: string };
      } catch { /* Storage can be disabled; the in-memory key still protects immediate retries. */ }
    }
    const idempotencyKey = previousAttempt?.fingerprint === fingerprint ? previousAttempt.key : crypto.randomUUID();
    invoicePaymentAttempts.current.set(invoice.id, { fingerprint, key: idempotencyKey });
    try { sessionStorage.setItem(storageKey, JSON.stringify({ fingerprint, key: idempotencyKey })); } catch { /* The request still uses its in-memory key. */ }
    try {
      await postJson(`/api/accounting/invoices/${encodeURIComponent(invoice.id)}/payments`, "POST", {
        ...paymentRequest,
        idempotencyKey,
      });
      setEntries(await fetchLedgerEntries(workspaceId, year));
      setInvoices(await fetchAccountingInvoices(workspaceId, year));
      invoicePaymentAttempts.current.delete(invoice.id);
      try { sessionStorage.removeItem(storageKey); } catch { /* Ignore unavailable browser storage. */ }
      setMessage("Paiement enregistré. Une dépense à vérifier a été ajoutée au registre à sa date réelle.");
    } catch (cause) { setError(cause instanceof Error ? cause.message : "Le paiement n’a pas été enregistré."); }
    finally { setInvoiceBusy(false); }
  }

  async function deleteAccountingInvoice(invoice: AccountingInvoice) {
    if (!workspaceId || !window.confirm(`Supprimer la facture de ${invoice.supplierName} (${formatEuroCents(invoice.totalCents)}) ? Cette suppression sera bloquée si un paiement ou une écriture y est lié.`)) return;
    setInvoiceBusy(true); setError(""); setMessage("");
    try {
      const response = await fetch(`/api/accounting/invoices/${encodeURIComponent(invoice.id)}`, { method: "DELETE", cache: "no-store" });
      const result = await response.json() as { error?: string };
      if (!response.ok) throw new Error(result.error || "Suppression impossible.");
      setInvoices(await fetchAccountingInvoices(workspaceId, year));
      setDeletedInvoicesState({ workspaceId, invoices: await fetchDeletedAccountingInvoices(workspaceId) });
      setMessage("Facture supprimée. Le document original reste conservé dans les documents privés.");
    } catch (cause) { setError(cause instanceof Error ? cause.message : "Suppression impossible."); }
    finally { setInvoiceBusy(false); }
  }

  async function restoreAccountingInvoice(invoiceId: string) {
    if (!workspaceId) return;
    setInvoiceBusy(true); setError("");
    try {
      const response = await fetch(`/api/accounting/invoices/${encodeURIComponent(invoiceId)}`, { method: "POST", cache: "no-store" });
      const result = await response.json() as { error?: string };
      if (!response.ok) throw new Error(result.error || "Restauration impossible.");
      setInvoices(await fetchAccountingInvoices(workspaceId, year));
      setDeletedInvoicesState({ workspaceId, invoices: await fetchDeletedAccountingInvoices(workspaceId) });
      setMessage("Facture restaurée.");
    } catch (cause) { setError(cause instanceof Error ? cause.message : "Restauration impossible."); }
    finally { setInvoiceBusy(false); }
  }

  async function createCategory(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!workspaceId) return;
    const form = event.currentTarget;
    const data = new FormData(form);
    setSaving(true); setError(""); setMessage("");
    try {
      const category = await postJson("/api/accounting/categories", "POST", {
        workspaceId, code: String(data.get("categoryCode")), label: String(data.get("categoryLabel")),
        entryType: String(data.get("categoryType")),
      }) as Category;
      setCategories((current) => [...current, category].sort((a, b) => a.entryType.localeCompare(b.entryType) || a.label.localeCompare(b.label, "fr")));
      form.reset();
      setMessage("Catégorie de classement ajoutée. Elle ne détermine pas la déductibilité fiscale.");
    } catch (cause) { setError(cause instanceof Error ? cause.message : "Création de la catégorie impossible."); }
    finally { setSaving(false); }
  }

  async function saveTaxProfile(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!workspaceId || !buildingId || !validYear) return;
    const form = event.currentTarget;
    const data = new FormData(form);
    const submitter = (event.nativeEvent as SubmitEvent).submitter as HTMLButtonElement | null;
    const status = submitter?.value === "confirmed" ? "confirmed" : "needs_review";
    setSaving(true); setError(""); setMessage("");
    try {
      const result = await postJson("/api/accounting/tax-profiles", "PUT", {
        workspaceId, buildingId, unitId: selectedUnitId || null, year: Number(year),
        rentalType: String(data.get("rentalType")), taxRegime: String(data.get("taxRegime")), status,
      }) as TaxProfile;
      setTaxProfile(result);
      setMessage(status === "confirmed" ? "Profil fiscal annuel confirmé et journalisé." : "Profil fiscal enregistré à vérifier.");
    } catch (cause) { setError(cause instanceof Error ? cause.message : "Enregistrement du profil fiscal impossible."); }
    finally { setSaving(false); }
  }

  async function updateReview(entry: Entry, status: "needs_review" | "confirmed" | "excluded", categoryCode = entry.categoryCode ?? null) {
    if (!workspaceId) return;
    setSaving(true); setError(""); setMessage("");
    try {
      await postJson(`/api/accounting/entries/${encodeURIComponent(entry.id)}/review`, "PATCH", { workspaceId, status, categoryCode });
      setEntries(await fetchLedgerEntries(workspaceId, year));
      setMessage(status === "confirmed" ? "Revue humaine confirmée et journalisée." : status === "excluded" ? "Écriture exclue et journalisée." : "Écriture remise à vérifier.");
    } catch (cause) { setError(cause instanceof Error ? cause.message : "Mise à jour de la revue impossible."); }
    finally { setSaving(false); }
  }

  function assignCategory(entry: Entry, categoryCode: string | null) {
    void updateReview(entry, "needs_review", categoryCode);
  }

  async function archiveEntry(id: string) {
    if (!workspaceId) return;
    setSaving(true);
    setError("");
    setMessage("");
    try {
      await postJson("/api/accounting/entries", "DELETE", { workspaceId, id });
      setEntries(await fetchLedgerEntries(workspaceId, year));
      if (editing?.id === id) setEditing(null);
      setMessage("Écriture archivée. Elle peut être restaurée depuis les écritures archivées.");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Suppression impossible.");
    } finally {
      setSaving(false);
    }
  }

  async function restoreEntry(id: string) {
    if (!workspaceId) return;
    setSaving(true); setError(""); setMessage("");
    try {
      await postJson(`/api/accounting/entries/${encodeURIComponent(id)}/restore`, "POST", { workspaceId });
      setEntries(await fetchLedgerEntries(workspaceId, year));
      setArchivedEntries((current) => current.filter((entry) => entry.id !== id));
      setMessage("Écriture restaurée et journalisée.");
    } catch (cause) { setError(cause instanceof Error ? cause.message : "Restauration impossible."); }
    finally { setSaving(false); }
  }

  function loadArchivedEntries() {
    if (!workspaceId) return;
    if (showArchived) { setShowArchived(false); return; }
    setError("");
    setShowArchived(true);
  }

  return (
    <>
      <div className="ledger-bar">
        {sessionReady && session?.workspaces.length ? <>
          <label>Espace de travail<select value={workspaceId} disabled={saving || reading} onChange={(event) => selectWorkspace(event.target.value)}>
            {session.workspaces.map((workspace) => <option key={workspace.workspace_id} value={workspace.workspace_id}>{workspace.workspace_name}</option>)}
          </select></label>
          <label>Adresse<select value={buildingId} disabled={saving || reading || workspaceBuildings.length === 0} onChange={(event) => selectBuilding(event.target.value)}>
            {workspaceBuildings.map((building) => <option key={building.building_id} value={building.building_id}>{building.building_label} — {building.address_line1}, {building.postal_code} {building.locality}</option>)}
          </select></label>
        </> : sessionReady ? <p role="alert">Aucun espace de comptabilité n&apos;est associé à ce compte.</p> : <p role="status">Chargement du compte…</p>}
        <label>Année fiscale<input type="number" min="1900" max="2200" step="1" value={year} disabled={saving || reading} onChange={selectYear} /></label>
        <button type="button" onClick={download} disabled={!rows.length || !validYear}>Télécharger le CSV</button>
      </div>
      {loadingEntries && <p role="status">Chargement du registre…</p>}
      {!validYear && <p role="alert">Saisissez une année entre 1900 et 2200.</p>}
      {error && <p role="alert" className="ledger-error">{error}</p>}
      {message && <p role="status">{message}</p>}

      <section className="ledger-panel" aria-labelledby="tax-profile-title">
        <h2 id="tax-profile-title">Profil fiscal du bien pour {year}</h2>
        {selectedBuilding ? <>
          <p>{selectedBuilding.building_label}{unitRef ? ` · lot ${unitRef}` : " · adresse entière"}{currentTaxProfile ? ` · ${reviewStatusLabel(currentTaxProfile.status)}` : " · non renseigné"}</p>
          <p>Ce profil décrit la situation que vous déclarez pour cette année. Il ne calcule pas la déductibilité des écritures.</p>
          {loadingTaxProfile ? <p role="status">Chargement du profil fiscal…</p> : <form key={`${workspaceId}-${buildingId}-${selectedUnitId || "building"}-${year}-${currentTaxProfile?.id ?? "new"}`} className="ledger-bar" onSubmit={saveTaxProfile}>
            <label>Type de location<select name="rentalType" defaultValue={currentTaxProfile?.rentalType ?? "unfurnished"}><option value="unfurnished">Location nue</option><option value="furnished">Location meublée</option><option value="other">Autre</option></select></label>
            <label>Régime fiscal déclaré<input name="taxRegime" defaultValue={currentTaxProfile?.taxRegime ?? ""} required maxLength={120} placeholder="Ex. régime réel" /></label>
            <button name="profileAction" value="needs_review" disabled={saving || !validYear}>{saving ? "Enregistrement…" : "Enregistrer à vérifier"}</button>
            <button name="profileAction" value="confirmed" disabled={saving || !validYear}>{saving ? "Enregistrement…" : "Confirmer ce profil pour l’année"}</button>
          </form>}
        </> : <p>Sélectionnez une adresse pour renseigner son profil fiscal annuel.</p>}
      </section>

      <section className="ledger-panel" aria-labelledby="categories-title">
        <h2 id="categories-title">Catégories comptables</h2>
        <p>Créez vos propres catégories pour classer recettes et dépenses. Ce classement n’est pas une validation fiscale.</p>
        {categories.length ? <ul>{categories.map((category) => <li key={`${category.entryType}-${category.code}`}>{category.entryType === "income" ? "Recette" : "Dépense"} · {category.label} <small>({category.code})</small></li>)}</ul> : <p>Aucune catégorie créée pour cet espace.</p>}
        <details>
          <summary>Ajouter une catégorie</summary>
          <form className="ledger-bar" onSubmit={createCategory}>
            <label>Code stable<input name="categoryCode" required maxLength={80} pattern="[A-Za-z0-9_-]+" /></label>
            <label>Nom affiché<input name="categoryLabel" required maxLength={120} /></label>
            <label>Type<select name="categoryType" defaultValue="expense"><option value="expense">Dépense</option><option value="income">Recette</option></select></label>
            <button disabled={saving || !workspaceId}>{saving ? "Enregistrement…" : "Ajouter la catégorie"}</button>
          </form>
        </details>
      </section>

      <section className="ledger-panel" aria-labelledby="add-entry-title">
        <h2 id="add-entry-title">{editing ? "Modifier l&apos;écriture" : "Ajouter une écriture"}</h2>
        <form key={editing?.id ?? "new"} className="ledger-bar" onSubmit={saveEntry}>
          <label>Date de paiement ou d&apos;encaissement<input type="date" name="date" defaultValue={editing?.occurredOn} required /></label>
          <label>Type<select name="type" value={entryType} onChange={(event) => { const nextType = event.target.value as "income" | "expense"; setEntryType(nextType); if (nextType !== entryType) setEntryCategoryCode(""); }}><option value="expense">Dépense</option><option value="income">Recette</option></select></label>
          <label>Libellé<input name="description" defaultValue={editing?.description} required maxLength={2000} /></label>
          <label>Catégorie (facultatif)<select name="categoryCode" value={entryCategoryCode} onChange={(event) => setEntryCategoryCode(event.target.value)}><option value="">À classer</option>{categories.filter((category) => category.entryType === entryType).map((category) => <option key={category.code} value={category.code}>{category.label}</option>)}</select></label>
          <label>Appartement (facultatif)<select name="unit" value={unitRef} onChange={(event) => setUnitRef(event.target.value)}><option value="">Toute l&apos;adresse</option>{selectedBuilding?.units.map((unit) => <option key={unit.id} value={unit.reference}>{unit.reference}</option>)}</select></label>
          <label>Total payé (€)<input name="amount" value={amountText} onChange={(event) => {
            setAmountText(event.target.value);
            try { const cents = parseEuroToCents(event.target.value); setAdministrativeShareCents((current) => shareManuallySet ? Math.min(current, cents) : cents); } catch { setAdministrativeShareCents(0); }
          }} inputMode="decimal" required maxLength={32} /></label>
          <label>Part administrative<input type="range" min="0" max={totalCents} step="1" value={safeAdministrativeShare}
            aria-label="Part administrative dans le total payé" onChange={(event) => { setAdministrativeShareCents(Number(event.target.value)); setShareManuallySet(true); }} />
            <output>{formatEuroCents(safeAdministrativeShare)}</output>
          </label>
          <p>Frais annexes internes hors export administratif : {formatEuroCents(internalShareCents)}</p>
          <button disabled={!validYear || !workspaceId || !buildingId || saving}>{saving ? "Enregistrement…" : editing ? "Enregistrer la modification" : "Ajouter"}</button>
          {editing && <button type="button" onClick={() => { setEditing(null); setEntryType("expense"); setEntryCategoryCode(""); setUnitRef(""); setAmountText(""); setAdministrativeShareCents(0); setShareManuallySet(false); }}>Annuler la modification</button>}
        </form>
      </section>

      <section className="ledger-panel" aria-labelledby="accounting-invoices-title">
        <h2 id="accounting-invoices-title">Factures et paiements de {year}</h2>
        <p>Enregistrez la facture et son bien. Chaque paiement réel crée une seule dépense à sa date de paiement et, si la facture est liée à un chantier, alimente aussi son suivi.</p>
        {selectedBuilding ? <form className="ledger-bar" onSubmit={(event) => void createAccountingInvoice(event)}>
          <label>Fournisseur<input name="supplierName" value={invoiceFields.supplierName} onChange={(event) => setInvoiceFields((current) => ({ ...current, supplierName: event.target.value }))} required maxLength={300} /></label>
          <label>Numéro de facture<input name="invoiceNumber" value={invoiceFields.invoiceNumber} onChange={(event) => setInvoiceFields((current) => ({ ...current, invoiceNumber: event.target.value }))} maxLength={120} /></label>
          <label>Date de facture<input name="invoiceDate" type="date" value={invoiceFields.invoiceDate} onChange={(event) => setInvoiceFields((current) => ({ ...current, invoiceDate: event.target.value }))} /></label>
          <label>Total TTC (€)<input name="invoiceTotal" inputMode="decimal" value={invoiceFields.total} onChange={(event) => setInvoiceFields((current) => ({ ...current, total: event.target.value }))} required maxLength={32} /></label>
          <label>Lot<select name="unitId" defaultValue=""><option value="">Adresse entière</option>{selectedBuilding.units.filter((unit) => unit.active).map((unit) => <option key={unit.id} value={unit.id}>{unit.reference}</option>)}</select></label>
          <label>Chantier lié<select name="projectId" defaultValue=""><option value="">Aucun chantier</option>{links.projects.filter((project) => project.building_id === buildingId && project.status === "active").map((project) => <option key={project.project_id} value={project.project_id}>{project.project_name}</option>)}</select></label>
          <label>Facture PDF ou image<input name="invoiceFile" type="file" accept="application/pdf,image/jpeg,image/png,image/webp" required onChange={(event) => {
            setInvoiceFields({ supplierName: "", invoiceNumber: "", invoiceDate: "", total: "" });
            void readAccountingInvoice(event.currentTarget.files?.[0] ?? null);
          }} /></label>
          <button disabled={invoiceBusy || invoiceOcrBusy || saving || !workspaceId}>{invoiceBusy ? "Enregistrement…" : invoiceOcrBusy ? "Lecture OCR en cours…" : "Ajouter la facture"}</button>
        </form> : <p>Sélectionnez une adresse pour ajouter une facture.</p>}
        {invoiceOcrProgress && <p role="status">{invoiceOcrProgress}</p>}
        {invoiceOcr && selectedAccountingInvoiceFile && invoiceOcrNeedsSecondPass(invoiceOcr) && <p>La lecture locale semble incomplète. Vous pouvez envoyer les pages converties en images au LiteLLM configuré par l’administrateur. Aucun envoi n’a lieu sans votre action.</p>}
        {invoiceOcr && selectedAccountingInvoiceFile && invoiceOcrNeedsSecondPass(invoiceOcr) && <button type="button" className="secondary-button" disabled={invoiceBusy || invoiceOcrBusy} onClick={() => void retryAccountingInvoiceWithLiteLLM()}>{invoiceOcrBusy ? "Analyse en cours…" : "Envoyer les pages à LiteLLM pour une seconde lecture"}</button>}
        {invoiceOcr && <details>
          <summary>{invoiceOcr.lines.length} ligne(s) OCR à contrôler avant l’ajout</summary>
          {invoiceOcr.lines.length ? <ul>{invoiceOcr.lines.slice(0, 40).map((line, index) => <li key={`${line.sourcePage}-${index}`}>Page {line.sourcePage} · {line.description} · {formatEuroCents(line.lineTotalCents)}</li>)}</ul> : <p>Aucune ligne de montant détectée; le texte intégral restera indexé pour la recherche.</p>}
        </details>}
        <details>
          <summary>Factures supprimées ({deletedInvoices.length})</summary>
          {deletedInvoices.length ? <ul>{deletedInvoices.map((invoice) => <li key={invoice.id}>
            {invoice.supplierName}{invoice.invoiceNumber ? ` · ${invoice.invoiceNumber}` : ""} · {formatEuroCents(invoice.totalCents)} · {invoice.buildingLabel} · supprimée le {new Date(invoice.deletedAt).toLocaleDateString("fr-FR")}
            {invoice.invoiceDate ? ` · facture du ${invoice.invoiceDate}` : ""} · <a href={`/api/documents/${encodeURIComponent(invoice.documentId)}`} target="_blank" rel="noreferrer">{invoice.filename}</a>{" "}
            <button type="button" className="secondary-button" disabled={invoiceBusy} onClick={() => void restoreAccountingInvoice(invoice.id)}>Rétablir</button>
          </li>)}</ul> : <p>Aucune facture supprimée.</p>}
        </details>
        {invoiceBusy && <p role="status">Enregistrement en cours…</p>}
        {invoices.length ? <div className="ledger-table" tabIndex={0} role="region" aria-labelledby="accounting-invoices-title"><table><thead><tr><th>Facture</th><th>Bien / chantier</th><th>Total</th><th>Payé / reste</th><th>OCR / revue</th><th>Paiement à enregistrer</th></tr></thead><tbody>{invoices.map((invoice) => {
          const remaining = Math.max(0, invoice.totalCents - invoice.paidCents);
          return <tr key={invoice.id}>
            <td>{invoice.supplierName}{invoice.invoiceNumber ? ` · ${invoice.invoiceNumber}` : ""}<br />{invoice.invoiceDate || "Date à préciser"} · {reviewStatusLabel(invoice.reviewStatus)}<br /><a href={`/api/documents/${encodeURIComponent(invoice.documentId)}`} target="_blank" rel="noreferrer">{invoice.filename}</a><br /><button type="button" className="secondary-button" disabled={invoiceBusy} onClick={() => void deleteAccountingInvoice(invoice)}>Supprimer la facture</button></td>
            <td>{session?.buildings.find((building) => building.building_id === invoice.buildingId)?.building_label ?? "Bien"}{invoice.unitRef ? ` · lot ${invoice.unitRef}` : ""}
              <ProjectLink options={links} source={{ documentId: invoice.documentId, buildingId: invoice.buildingId, invoiceId: invoice.id, projectId: invoice.projectId }} />
            </td>
            <td>{formatEuroCents(invoice.totalCents)}</td>
            <td>{formatEuroCents(invoice.paidCents)} / {formatEuroCents(remaining)}</td>
            <td>{invoice.ocrText || invoice.ocrLines.length ? <details>
              <summary>{invoice.ocrLines.length} ligne(s) · {invoice.ocrLines.some((line) => line.reviewStatus === "needs_review") ? "à vérifier" : "revue effectuée"}</summary>
              {invoice.ocrText && <details><summary>Extrait du texte OCR reconnu</summary><pre className="invoice-ocr-text">{invoice.ocrText.slice(0, 6000)}{invoice.ocrText.length > 6000 ? "…" : ""}</pre></details>}
              {invoice.ocrLines.map((line) => <details key={line.id}>
                <summary>Page {line.sourcePage ?? "?"} · {line.description} · {line.lineTotalCents === null ? "montant à préciser" : formatEuroCents(line.lineTotalCents)} · {reviewStatusLabel(line.reviewStatus)}</summary>
                <form className="ledger-bar" onSubmit={(event) => void saveAccountingInvoiceLine(event, invoice, line)}>
                  <label>Désignation<input name="description" defaultValue={line.description} required maxLength={500} /></label>
                  <label>Quantité<input name="quantity" inputMode="decimal" defaultValue={line.quantity ?? ""} /></label>
                  <label>Unité<input name="unit" defaultValue={line.unit ?? ""} maxLength={50} /></label>
                  <label>Prix unitaire (€)<input name="unitPrice" inputMode="decimal" defaultValue={centsInput(line.unitPriceCents)} /></label>
                  <label>Total ligne (€)<input name="lineTotal" inputMode="decimal" defaultValue={centsInput(line.lineTotalCents)} /></label>
                  <label>Base<select name="amountBasis" defaultValue={line.amountBasis}><option value="unknown">À préciser</option><option value="before_tax">HT</option><option value="after_tax">TTC</option></select></label>
                  <label>Taxe (%)<input name="taxRate" inputMode="decimal" defaultValue={line.taxRateBasisPoints === null ? "" : String(line.taxRateBasisPoints / 100)} /></label>
                  <label>Montant taxe (€)<input name="taxAmount" inputMode="decimal" defaultValue={centsInput(line.taxAmountCents)} /></label>
                  <label>Revue<select name="reviewStatus" defaultValue={line.reviewStatus}><option value="needs_review">À vérifier</option><option value="confirmed">Confirmer</option><option value="excluded">Exclure</option></select></label>
                  <button disabled={invoiceBusy}>Enregistrer la revue</button>
                </form>
              </details>)}
            </details> : <span>Aucune extraction OCR</span>}</td>
            <td>{remaining > 0 ? <form className="ledger-bar" onSubmit={(event) => void recordInvoicePayment(event, invoice)}>
              <label>Date de paiement<input name="paidOn" type="date" defaultValue={localToday()} required /></label>
              <label>Montant payé (€)<input name="paidAmount" inputMode="decimal" defaultValue={formatEuroCents(remaining)} required /></label>
              <label>Payé par<select name="paidBy" defaultValue={invoice.projectId ? "mandatary" : "owner"}><option value="owner">Propriétaire</option><option value="mandatary">Mandataire</option><option value="other">Autre</option></select></label>
              <label>Catégorie à classer<select name="categoryCode" defaultValue=""><option value="">À choisir ensuite</option>{categories.filter((category) => category.entryType === "expense").map((category) => <option key={category.code} value={category.code}>{category.label}</option>)}</select></label>
              <button disabled={invoiceBusy || saving}>{invoiceBusy ? "Enregistrement…" : "Enregistrer le paiement"}</button>
            </form> : <span>Soldée</span>}</td>
          </tr>;
        })}</tbody></table></div> : <p>Aucune facture pour ce bien et cette année.</p>}
      </section>

      <section className="ledger-panel" aria-labelledby="import-title">
        <h2 id="import-title">Importer un registre CSV</h2>
        <label>Fichier CSV au format Compta Immo<input type="file" accept=".csv,text/csv" onChange={loadCsv} disabled={!validYear || !workspaceId || !buildingId || saving || reading} /></label>
        {reading && <p role="status">Lecture du fichier…</p>}
        {preview && (
          <>
            <p role="status">{preview.rows.length} ligne(s) valide(s), {preview.errors.length} erreur(s).</p>
            {!preview.canImport && <p>Corrigez les erreurs dans le fichier puis importez-le à nouveau.</p>}
            {preview.errors.length > 0 && <ul className="ledger-error">{preview.errors.slice(0, 20).map((item, index) => <li key={index}>Enregistrement {item.row} · {item.field} · {item.message}</li>)}</ul>}
            {conflicts.length > 0 && <p role="alert" className="ledger-error">{conflicts.length} identifiant(s) existent déjà dans le registre. Retirez les lignes en double du fichier avant de le réimporter.</p>}
            {preview.rows.length > 0 && <EntryTable rows={preview.rows.slice(0, 20)} categories={categories} />}
            {preview.rows.length > 20 && <p>Aperçu des 20 premières lignes valides.</p>}
            <div className="ledger-bar">
              <button type="button" onClick={acceptPreview} disabled={!preview.canImport || !preview.rows.length || conflicts.length > 0 || saving || reading}>Confirmer l&apos;import</button>
              <button type="button" onClick={() => setPreview(null)}>Annuler l&apos;import</button>
            </div>
          </>
        )}
      </section>

      <section className="ledger-panel" aria-labelledby="entries-title">
        <h2 id="entries-title">Écritures de l&apos;année</h2>
        {rows.length ? <EntryTable rows={rows} links={links} busy={saving || uploading} categories={categories} assignCategory={assignCategory} review={(row, status) => { void updateReview(row, status); }} attach={(row, file) => { void attachDocument(row, file); }} edit={(row) => {
          setEditing(row);
          setEntryType(row.entryType);
          setEntryCategoryCode(row.categoryCode ?? "");
          setBuildingId(row.buildingRef ?? buildingId);
          setUnitRef(row.unitRef ?? "");
          setAmountText(formatEuroCents(row.amountCents!));
          setAdministrativeShareCents(row.administrativeAmountCents ?? row.amountCents!);
          setShareManuallySet(true);
          setError("");
          setMessage("");
          document.getElementById("add-entry-title")?.scrollIntoView();
        }} remove={(id) => { void archiveEntry(id); }} /> : loadingEntries ? <p>Chargement du registre…</p> : <p>Aucune écriture pour cette année.</p>}
        <button type="button" disabled={saving || !workspaceId} onClick={() => { void loadArchivedEntries(); }}>{showArchived ? "Masquer les écritures archivées" : "Afficher les écritures archivées"}</button>
        {showArchived && <>
          <h3>Écritures archivées</h3>
          {archivedEntries.filter((row) => row.taxYear === Number(year)).length ? <EntryTable rows={archivedEntries.filter((row) => row.taxYear === Number(year))} busy={saving || uploading} restore={(id) => { void restoreEntry(id); }} /> : <p>Aucune écriture archivée pour cette année.</p>}
        </>}
        {uploading && <p role="status">Ajout et vérification du document.</p>}
      </section>
    </>
  );
}
