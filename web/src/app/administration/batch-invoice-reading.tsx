"use client";

import { useEffect, useRef, useState } from "react";
import type { RereadCandidate } from "@/server/ocr/reread-candidates";
import { readStoredInvoice } from "../invoice-reader";
import { requestJson } from "../request-json";

type Scope = "missing" | "all";
/** Kept in the browser, so that a reload or a closed tab resumes where the reading stopped. Nothing restarts by itself. */
type Batch = { scope: Scope; invoices: RereadCandidate[]; done: string[]; failed: Record<string, string> };
/** What the AI reading settings say about the agent. */
export type BatchReadingSettings = { available: boolean; reason: string | null; effective: { host: string; model: string } | null };

const storageKey = (workspaceId: string) => `compta:relecture-ia:${workspaceId}`;

function loadBatch(workspaceId: string): Batch | null {
  try {
    const value = JSON.parse(window.localStorage.getItem(storageKey(workspaceId)) ?? "null") as Batch | null;
    return value && Array.isArray(value.invoices) && Array.isArray(value.done) && value.failed && typeof value.failed === "object" ? value : null;
  } catch { return null; }
}

const plural = (count: number, one: string, many: string) => `${count} ${count > 1 ? many : one}`;
const label = (invoice: RereadCandidate) => `${invoice.supplierName}${invoice.invoiceNumber ? ` n° ${invoice.invoiceNumber}` : ""}`;

/** Reads again, one at a time and only on request, the invoices imported without lines, or all of them. */
export default function BatchInvoiceReading({ workspaceId, settings }: { workspaceId: string; settings: BatchReadingSettings }) {
  const [scope, setScope] = useState<Scope>("missing");
  const [preview, setPreview] = useState<{ scope: Scope; invoices: RereadCandidate[]; reviewedCount: number } | null>(null);
  // This section is drawn in the browser only, once the settings are loaded, so the saved batch is read at once.
  const [batch, setBatch] = useState<Batch | null>(() => loadBatch(workspaceId));
  const [running, setRunning] = useState(false);
  const [current, setCurrent] = useState("");
  const [error, setError] = useState("");
  const stop = useRef(false);

  useEffect(() => {
    if (batch || !settings.available) return;
    const controller = new AbortController();
    requestJson<{ invoices: RereadCandidate[]; reviewedCount: number }>(`/api/admin/ai-reading/invoices?workspaceId=${encodeURIComponent(workspaceId)}&scope=${scope}`, "GET", undefined, controller.signal)
      .then((found) => { if (!Array.isArray(found.invoices)) throw new Error("Les factures à relire sont indisponibles."); setPreview({ scope, ...found }); })
      .catch((cause: unknown) => { if (!controller.signal.aborted) setError(cause instanceof Error ? cause.message : "Les factures à relire sont indisponibles."); });
    return () => controller.abort();
  }, [workspaceId, scope, batch, settings.available]);

  function save(next: Batch | null) {
    if (next) window.localStorage.setItem(storageKey(workspaceId), JSON.stringify(next));
    else window.localStorage.removeItem(storageKey(workspaceId));
    setBatch(next);
  }

  /** One invoice at a time. A pause takes effect once the invoice being read is stored. */
  async function run(start: Batch) {
    stop.current = false;
    setRunning(true); setError("");
    let state = start;
    try {
      for (const invoice of state.invoices) {
        if (stop.current) break;
        if (state.done.includes(invoice.id) || state.failed[invoice.id]) continue;
        setCurrent(label(invoice));
        try {
          await readStoredInvoice(invoice, workspaceId, { withAi: true, keepReviewedLines: true });
          state = { ...state, done: [...state.done, invoice.id] };
        } catch (cause) {
          state = { ...state, failed: { ...state.failed, [invoice.id]: cause instanceof Error ? cause.message : "La lecture a échoué." } };
        }
        save(state);
      }
    } finally { setRunning(false); setCurrent(""); }
  }

  function start() {
    if (!preview?.invoices.length || !settings.effective) return;
    const { host, model } = settings.effective;
    if (!window.confirm(`Envoyer ${plural(preview.invoices.length, "facture", "factures")} à l’agent IA (${model} sur ${host}) ? Chaque facture est une lecture que ce fournisseur facture.`)) return;
    const next: Batch = { scope: preview.scope, invoices: preview.invoices, done: [], failed: {} };
    save(next);
    void run(next);
  }

  function retry() {
    if (!batch) return;
    const next = { ...batch, failed: {} };
    save(next);
    void run(next);
  }

  const failed = batch ? batch.invoices.filter((invoice) => batch.failed[invoice.id]) : [];
  const handled = batch ? batch.done.length + failed.length : 0;
  const finished = batch !== null && handled === batch.invoices.length;

  return <section className="ledger-panel" aria-labelledby="batch-reading-title">
    <h2 id="batch-reading-title">Relire les factures avec l’agent IA</h2>
    <p>Relit une à une les factures déjà enregistrées pour en extraire les lignes. Une facture dont vous avez confirmé, exclu ou corrigé une ligne est laissée telle quelle. Rien ne part sans votre clic.</p>
    {error && <p role="alert" className="ledger-error">{error}</p>}
    {batch ? <>
      <p role="status">{finished ? "Relecture terminée." : running ? `Lecture en cours : ${current}.` : "Relecture en pause. Elle reprend là où elle s’est arrêtée."}{" "}
        {plural(batch.done.length, "facture relue", "factures relues")} sur {batch.invoices.length}{failed.length ? `, ${plural(failed.length, "erreur", "erreurs")}` : ""}.</p>
      <progress max={batch.invoices.length} value={handled} aria-label="Avancement de la relecture" />
      <div className="button-row">
        {running ? <button type="button" onClick={() => { stop.current = true; }}>Mettre en pause</button>
          : !finished && <button type="button" disabled={!settings.available} onClick={() => void run(batch)}>Reprendre la relecture</button>}
        {!running && failed.length > 0 && <button type="button" className="secondary-button" disabled={!settings.available} onClick={retry}>Réessayer les erreurs</button>}
        {!running && <button type="button" className="secondary-button" onClick={() => save(null)}>{finished ? "Fermer le bilan" : "Abandonner la relecture"}</button>}
      </div>
      {failed.length > 0 && <details open={!running}>
        <summary>Factures non relues ({failed.length})</summary>
        <ul className="document-list">{failed.map((invoice) => <li key={invoice.id}><span>{label(invoice)}</span><small>{batch.failed[invoice.id]}</small></li>)}</ul>
      </details>}
    </> : !settings.available ? <p>L’agent IA n’est pas prêt : {settings.reason} Réglez-le ci-dessus avant de lancer une relecture.</p> : <>
      <fieldset className="choice-list">
        <legend>Factures à relire</legend>
        <label className="checkbox-label"><input type="radio" name="batch-scope" checked={scope === "missing"} onChange={() => setScope("missing")} /> Seulement celles qui n’ont aucune ligne</label>
        <label className="checkbox-label"><input type="radio" name="batch-scope" checked={scope === "all"} onChange={() => setScope("all")} /> Toutes, y compris celles dont les lignes n’ont pas été vérifiées</label>
      </fieldset>
      {preview?.scope === scope ? <>
        <p><strong>{plural(preview.invoices.length, "facture sera envoyée", "factures seront envoyées")}</strong> à l’agent IA ({settings.effective?.model} sur {settings.effective?.host}). Le fournisseur facture chaque lecture.
          {preview.reviewedCount > 0 && ` ${plural(preview.reviewedCount, "facture dont des lignes ont été vérifiées est laissée", "factures dont des lignes ont été vérifiées sont laissées")} de côté.`}</p>
        <button type="button" disabled={!preview.invoices.length} onClick={start}>Lancer la relecture</button>
      </> : !error && <p role="status">Comptage des factures…</p>}
    </>}
  </section>;
}
