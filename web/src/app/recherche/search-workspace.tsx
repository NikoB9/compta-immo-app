"use client";

import { useEffect, useState } from "react";
import type { FormEvent } from "react";
import { formatEuroCents } from "../../../../packages/domain/src/money.js";
import { frenchDate, ledgerUrl, reviewStatusLabel } from "../ledger-format";

type Workspace = { workspace_id: string; workspace_name: string };
type Project = { project_id: string; workspace_id: string; building_id: string; project_name: string; status: string };
type Session = { workspaces: Workspace[]; projects: Project[] };
type InvoiceResult = {
  type: "invoice"; invoiceId: string; year: number; supplierName: string; invoiceNumber: string | null; invoiceDate: string | null;
  amountCents: number; documentId: string; filename: string; buildingLabel: string | null; addressLine1: string | null;
  postalCode: string | null; locality: string | null; unitRef: string | null; projectId: string | null;
  projectName: string | null; ocrStatus: string | null; excerpt: string | null;
};
type EntryResult = {
  type: "entry"; entryId: string; year: number; entryReference: string; occurredOn: string; entryType: string; description: string;
  amountCents: number; reviewStatus: string; buildingLabel: string; addressLine1: string; unitRef: string | null;
  invoiceId: string | null; documentId: string | null; filename: string | null;
};
type Results = { invoices: InvoiceResult[]; entries: EntryResult[] };

export default function SearchWorkspace() {
  const [session, setSession] = useState<Session | null>(null);
  const [workspaceId, setWorkspaceId] = useState("");
  const [projectId, setProjectId] = useState("");
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<Results | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    let active = true;
    fetch("/api/auth/session", { cache: "no-store" })
      .then(async (response) => {
        const body = await response.json();
        if (!response.ok) throw new Error(body.error || "Impossible de charger les espaces accessibles.");
        return body as Session;
      })
      .then((value) => {
        if (!active) return;
        setSession(value);
        const selectedWorkspaceId = value.workspaces[0]?.workspace_id ?? "";
        setWorkspaceId(selectedWorkspaceId);
        // A guest has no workspace to search, only the projects shared with them.
        setProjectId(selectedWorkspaceId ? "" : value.projects[0]?.project_id ?? "");
      })
      .catch((cause: unknown) => { if (active) setError(cause instanceof Error ? cause.message : "Session indisponible."); });
    return () => { active = false; };
  }, []);

  const projects = (session?.projects ?? []).filter((project) => !workspaceId || project.workspace_id === workspaceId);
  const ownerMode = Boolean(session?.workspaces.length);

  async function search(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    if (query.trim().length < 2 && !String(form.get("min")).trim() && !String(form.get("max")).trim()) {
      setError("Saisissez au moins deux caractères, ou un montant.");
      return;
    }
    const params = new URLSearchParams({ q: query.trim() });
    if (workspaceId) params.set("workspaceId", workspaceId);
    if (projectId) params.set("projectId", projectId);
    for (const key of ["min", "max", "dateFrom", "dateTo"]) {
      const value = String(form.get(key) ?? "").trim();
      if (value) params.set(key, value);
    }
    setLoading(true); setError("");
    try {
      const response = await fetch(`/api/search?${params.toString()}`, { cache: "no-store" });
      const body = await response.json();
      if (!response.ok) throw new Error(body.error || "La recherche a échoué.");
      setResults(body as Results);
    } catch (cause) { setError(cause instanceof Error ? cause.message : "La recherche a échoué."); }
    finally { setLoading(false); }
  }

  return <>
    <section className="ledger-panel" aria-labelledby="search-title">
      <h2 id="search-title">Chercher dans vos documents</h2>
      <form className="ledger-bar" onSubmit={(event) => void search(event)}>
        {ownerMode && <label>Espace<select value={workspaceId} onChange={(event) => { setWorkspaceId(event.target.value); setProjectId(""); setResults(null); }}>
          {(session?.workspaces ?? []).map((workspace) => <option key={workspace.workspace_id} value={workspace.workspace_id}>{workspace.workspace_name}</option>)}
        </select></label>}
        {projects.length > 0 && <label>{ownerMode ? "Chantier (facultatif)" : "Chantier accessible"}<select value={projectId} onChange={(event) => { setProjectId(event.target.value); setResults(null); }}>
          {ownerMode && <option value="">Tous les chantiers de l’espace</option>}
          {projects.map((project) => <option key={project.project_id} value={project.project_id}>{project.project_name}</option>)}
        </select></label>}
        <label>Mots, fournisseur, référence ou montant<input value={query} onChange={(event) => setQuery(event.target.value)} maxLength={120} placeholder="Ex. peinture durand, 109,07" /></label>
        <label>Montant min. (€)<input name="min" inputMode="decimal" maxLength={32} /></label>
        <label>Montant max. (€)<input name="max" inputMode="decimal" maxLength={32} /></label>
        <label>À partir du<input name="dateFrom" type="date" /></label>
        <label>Jusqu’au<input name="dateTo" type="date" /></label>
        <button disabled={loading || (!workspaceId && !projectId)}>{loading ? "Recherche…" : "Rechercher"}</button>
      </form>
      {error && <p className="ledger-error" role="alert">{error}</p>}
      {loading && <p role="status">Recherche dans les factures et le texte OCR…</p>}
    </section>

    {results && <section className="ledger-panel" aria-live="polite" aria-labelledby="results-title">
      <h2 id="results-title">Résultats · {results.invoices.length + results.entries.length}</h2>
      {(results.invoices.length === 50 || results.entries.length === 50) && <p>Seuls les 50 premiers résultats de chaque type sont affichés. Précisez la recherche.</p>}
      {!results.invoices.length && !results.entries.length && <p>Aucun résultat dans ce périmètre.</p>}
      {results.invoices.map((item) => <article className="search-result" key={`invoice-${item.invoiceId}`}>
        <div><p className="eyebrow">FACTURE · {item.ocrStatus ? `OCR ${item.ocrStatus === "completed" ? "terminé" : "à vérifier"}` : "sans OCR"}</p>
          <h3>{item.supplierName}{item.invoiceNumber ? ` · ${item.invoiceNumber}` : ""}</h3>
          <p>{item.buildingLabel ?? item.addressLine1 ?? "Bien non renseigné"}{item.unitRef ? ` · lot ${item.unitRef}` : ""}{item.projectName ? ` · chantier ${item.projectName}` : ""}</p>
          {item.invoiceDate && <p>Facture du {frenchDate(item.invoiceDate)}</p>}
          {item.excerpt && <p className="search-excerpt">{item.excerpt.split(/[⟦⟧]/).map((part, index) => index % 2 ? <mark key={index}>{part}</mark> : part)}</p>}
        </div>
        <div className="search-result-actions"><strong>{formatEuroCents(item.amountCents)}</strong>
          <a className="ledger-link" href={`/api/documents/${encodeURIComponent(item.documentId)}`} target="_blank" rel="noreferrer">Ouvrir {item.filename}</a>
          {item.projectId && <a className="ledger-link" href={`/chantiers?projectId=${encodeURIComponent(item.projectId)}`}>Ouvrir le chantier</a>}
          {ownerMode && <a className="ledger-link" href={ledgerUrl({ tab: "factures", year: item.year, row: item.invoiceId, workspaceId })}>Ouvrir dans la comptabilité</a>}
        </div>
      </article>)}
      {results.entries.map((item) => <article className="search-result" key={`entry-${item.entryId}`}>
        <div><p className="eyebrow">ÉCRITURE · {reviewStatusLabel(item.reviewStatus).toLowerCase()}{item.reviewStatus === "excluded" ? ", non comptée dans les totaux" : ""}</p>
          <h3>{item.description}</h3><p>{item.buildingLabel} · {item.addressLine1}{item.unitRef ? ` · lot ${item.unitRef}` : ""}</p>
          <p>{frenchDate(item.occurredOn)} · {item.entryType === "expense" ? "Dépense" : "Recette"}</p>
          {item.filename && item.documentId && <a className="ledger-link" href={`/api/documents/${encodeURIComponent(item.documentId)}`} target="_blank" rel="noreferrer">Ouvrir {item.filename}</a>}
        </div>
        <div className="search-result-actions"><strong>{formatEuroCents(item.amountCents)}</strong><a className="ledger-link" href={ledgerUrl({ tab: "ecritures", year: item.year, row: item.entryReference, workspaceId })}>Ouvrir dans la comptabilité</a></div>
      </article>)}
    </section>}
  </>;
}
