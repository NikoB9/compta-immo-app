"use client";

import { useEffect, useRef, useState } from "react";
import type { RereadCandidate } from "@/server/ocr/reread-candidates";
import { readStoredInvoice } from "../invoice-reader";
import { requestJson } from "../request-json";

type Scope = "missing" | "all";
/**
 * Kept in the browser, so that a reload or a closed tab resumes where the reading stopped. Nothing restarts by itself.
 * `sending` names the invoice sent to the agent and not yet stored: if the page goes meanwhile, it may have been read and billed.
 */
type Batch = { id: string; scope: Scope; invoices: RereadCandidate[]; done: string[]; failed: Record<string, string>; sending: string | null };
/** What the AI reading settings say about the agent. */
export type BatchReadingSettings = { available: boolean; reason: string | null; effective: { host: string; model: string } | null };

const storageKey = (workspaceId: string) => `compta:relecture-ia:${workspaceId}`;
const INTERRUPTED = "Lecture interrompue quand la page a été quittée. Elle n’a pas été renvoyée.";
const ELSEWHERE = "Relecture en cours dans un autre onglet. Mettez-la en pause là-bas pour la reprendre ici.";

function loadBatch(workspaceId: string): Batch | null {
  try {
    const value = JSON.parse(window.localStorage.getItem(storageKey(workspaceId)) ?? "null") as Batch | null;
    return value && typeof value.id === "string" && Array.isArray(value.invoices) && Array.isArray(value.done) && value.failed && typeof value.failed === "object"
      ? { ...value, sending: typeof value.sending === "string" ? value.sending : null } : null;
  } catch { return null; }
}

/**
 * Applies one change to the batch as it is stored now, so that what another page wrote meanwhile is kept.
 * Null when the batch was abandoned or replaced: the reading then stops.
 */
function updateBatch(workspaceId: string, id: string, change: (batch: Batch) => Batch): Batch | null {
  const current = loadBatch(workspaceId);
  if (current?.id !== id) return null;
  const next = change(current);
  window.localStorage.setItem(storageKey(workspaceId), JSON.stringify(next));
  return next;
}

/**
 * Runs the reading while holding the lock of the workspace, shared by every tab of the browser and released when the
 * tab closes. False when another page holds it. Without the Web Locks API the reading is not guarded across tabs.
 */
async function withBatchLock(workspaceId: string, task: () => Promise<void>): Promise<boolean> {
  if (!navigator.locks) { await task(); return true; }
  return navigator.locks.request(storageKey(workspaceId), { ifAvailable: true }, async (lock) => {
    if (!lock) return false;
    await task();
    return true;
  });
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
  const [elsewhere, setElsewhere] = useState(false);
  const [current, setCurrent] = useState("");
  const [error, setError] = useState("");
  const stop = useRef(false);

  const leaving = useRef(false);

  // Leaving the page or the workspace pauses the reading once the invoice being read is stored. A reload or a closed
  // tab cuts the request instead: the invoice then stays marked as sent, and is asked about when the reading resumes.
  useEffect(() => {
    const leave = () => { leaving.current = true; };
    window.addEventListener("beforeunload", leave);
    return () => { stop.current = true; window.removeEventListener("beforeunload", leave); };
  }, [workspaceId]);

  // What another tab reads shows here too, and this page waits for it.
  useEffect(() => {
    const check = () => void navigator.locks?.query().then((state) => { if (state.held?.some((lock) => lock.name === storageKey(workspaceId))) setElsewhere(true); });
    const follow = (event: StorageEvent) => { if (event.key === storageKey(workspaceId)) { setBatch(loadBatch(workspaceId)); check(); } };
    window.addEventListener("storage", follow);
    check();
    return () => window.removeEventListener("storage", follow);
  }, [workspaceId]);

  // Waits for the other page to stop reading, then shows where it stopped.
  useEffect(() => {
    if (!elsewhere || !navigator.locks) return;
    const controller = new AbortController();
    navigator.locks.request(storageKey(workspaceId), { mode: "shared", signal: controller.signal }, () => { setElsewhere(false); setBatch(loadBatch(workspaceId)); })
      .catch(() => undefined);
    return () => controller.abort();
  }, [workspaceId, elsewhere]);

  useEffect(() => {
    if (batch || !settings.available) return;
    const controller = new AbortController();
    requestJson<{ invoices: RereadCandidate[]; reviewedCount: number }>(`/api/admin/ai-reading/invoices?workspaceId=${encodeURIComponent(workspaceId)}&scope=${scope}`, "GET", undefined, controller.signal)
      .then((found) => { if (!Array.isArray(found.invoices)) throw new Error("Les factures à relire sont indisponibles."); setPreview({ scope, ...found }); })
      .catch((cause: unknown) => { if (!controller.signal.aborted) setError(cause instanceof Error ? cause.message : "Les factures à relire sont indisponibles."); });
    return () => controller.abort();
  }, [workspaceId, scope, batch, settings.available]);

  /**
   * One invoice at a time, in a single page per workspace. A pause takes effect once the invoice being read is stored.
   * @param begin gives the batch to read, once the lock is held
   */
  async function run(begin: () => Batch | null) {
    stop.current = false;
    setError("");
    const held = await withBatchLock(workspaceId, async () => {
      let state = begin();
      if (!state) return;
      const { id } = state;
      const record = (change: (batch: Batch) => Batch) => { state = updateBatch(workspaceId, id, change); setBatch(state); return state; };
      setRunning(true); setBatch(state);
      try {
        for (const invoice of state.invoices) {
          if (stop.current || !state) break;
          if (state.done.includes(invoice.id) || state.failed[invoice.id]) continue;
          if (state.sending === invoice.id && !window.confirm(`La lecture de ${label(invoice)} était en cours quand la page a été quittée : l’agent IA l’a peut-être déjà lue et facturée. La renvoyer ? Sinon, elle reste parmi les erreurs.`)) {
            record((batch) => ({ ...batch, sending: null, failed: { ...batch.failed, [invoice.id]: INTERRUPTED } }));
            continue;
          }
          if (!record((batch) => ({ ...batch, sending: invoice.id }))) break;
          setCurrent(label(invoice));
          let failure: string | null = null;
          try {
            await readStoredInvoice(invoice, workspaceId, { withAi: true, keepReviewedLines: true });
          } catch (cause) {
            if (leaving.current) break;
            failure = cause instanceof Error ? cause.message : "La lecture a échoué.";
          }
          record((batch) => ({
            ...batch, sending: null,
            ...(failure === null ? { done: batch.done.includes(invoice.id) ? batch.done : [...batch.done, invoice.id] } : { failed: { ...batch.failed, [invoice.id]: failure } }),
          }));
        }
      } finally { setRunning(false); setCurrent(""); }
    });
    if (!held) setElsewhere(true);
  }

  function start() {
    if (!preview?.invoices.length || !settings.effective) return;
    const { host, model } = settings.effective;
    if (!window.confirm(`Envoyer ${plural(preview.invoices.length, "facture", "factures")} à l’agent IA (${model} sur ${host}) ? Chaque facture est une lecture que ce fournisseur facture.`)) return;
    const next: Batch = { id: crypto.randomUUID(), scope: preview.scope, invoices: preview.invoices, done: [], failed: {}, sending: null };
    void run(() => { window.localStorage.setItem(storageKey(workspaceId), JSON.stringify(next)); return next; });
  }

  function abandon() {
    window.localStorage.removeItem(storageKey(workspaceId));
    setBatch(null);
  }

  const failed = batch ? batch.invoices.filter((invoice) => batch.failed[invoice.id]) : [];
  const handled = batch ? batch.done.length + failed.length : 0;
  const finished = batch !== null && handled === batch.invoices.length;
  const interrupted = !running && batch?.sending ? batch.invoices.find((invoice) => invoice.id === batch.sending) : undefined;
  const blocked = elsewhere && !running;

  return <section className="ledger-panel" aria-labelledby="batch-reading-title">
    <h2 id="batch-reading-title">Relire les factures avec l’agent IA</h2>
    <p>Relit une à une les factures déjà enregistrées pour en extraire les lignes. Une facture dont vous avez confirmé, exclu ou corrigé une ligne est laissée telle quelle. Rien ne part sans votre clic.</p>
    {error && <p role="alert" className="ledger-error">{error}</p>}
    {blocked && !batch && <p role="status">{ELSEWHERE}</p>}
    {batch ? <>
      <p role="status">{finished ? "Relecture terminée." : running ? `Lecture en cours : ${current}.` : blocked ? ELSEWHERE : "Relecture en pause. Elle reprend là où elle s’est arrêtée."}{" "}
        {plural(batch.done.length, "facture relue", "factures relues")} sur {batch.invoices.length}{failed.length ? `, ${plural(failed.length, "erreur", "erreurs")}` : ""}.</p>
      {interrupted && !blocked && <p>La lecture de {label(interrupted)} a été interrompue. Elle vous sera demandée avant d’être renvoyée.</p>}
      <progress max={batch.invoices.length} value={handled} aria-label="Avancement de la relecture" />
      <div className="button-row">
        {running ? <button type="button" onClick={() => { stop.current = true; }}>Mettre en pause</button>
          : !finished && <button type="button" disabled={!settings.available || blocked} onClick={() => void run(() => loadBatch(workspaceId))}>Reprendre la relecture</button>}
        {!running && failed.length > 0 && <button type="button" className="secondary-button" disabled={!settings.available || blocked}
          onClick={() => void run(() => updateBatch(workspaceId, batch.id, (stored) => ({ ...stored, failed: {} })))}>Réessayer les erreurs</button>}
        {!running && <button type="button" className="secondary-button" disabled={blocked} onClick={abandon}>{finished ? "Fermer le bilan" : "Abandonner la relecture"}</button>}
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
        <button type="button" disabled={!preview.invoices.length || blocked} onClick={start}>Lancer la relecture</button>
      </> : !error && <p role="status">Comptage des factures…</p>}
    </>}
  </section>;
}
