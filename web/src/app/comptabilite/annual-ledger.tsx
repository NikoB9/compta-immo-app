"use client";

import { useEffect, useRef, useState } from "react";
import { requestJson } from "../request-json";
import { useRefreshOnReturn } from "../use-refresh-on-return";
import { buildingAddress } from "./building-select";
import EntriesTab from "./entries-tab";
import InvoicesTab from "./invoices-tab";
import LedgerTabs from "./ledger-tabs";
import type { AccountingInvoice, Category, Entry, Ledger, ReviewNote, Session } from "./ledger-types";
import { focusRow } from "./record-table";
import ReviewNotesTab from "./review-notes-tab";
import SettingsTab from "./settings-tab";
import { isLedgerYear, useLedgerView } from "./use-ledger-view";

type YearData = { entries: Entry[]; invoices: AccountingInvoice[]; categories: Category[]; notes: ReviewNote[] };
const EMPTY: YearData = { entries: [], invoices: [], categories: [], notes: [] };

async function loadYear(workspaceId: string, year: number, signal?: AbortSignal): Promise<YearData> {
  const scope = `workspaceId=${encodeURIComponent(workspaceId)}`;
  const [entries, invoices, categories, notes] = await Promise.all([
    requestJson<Entry[]>(`/api/accounting/entries?${scope}&year=${year}`, "GET", undefined, signal),
    requestJson<AccountingInvoice[]>(`/api/accounting/invoices?${scope}&year=${year}`, "GET", undefined, signal),
    requestJson<Category[]>(`/api/accounting/categories?${scope}`, "GET", undefined, signal),
    requestJson<ReviewNote[]>(`/api/accounting/review-notes?${scope}&year=${year}`, "GET", undefined, signal),
  ]);
  return { entries, invoices, categories, notes };
}

/** A button that gets disabled or removed loses the focus. It returns to the button, else to its row, else to the open tab. */
function restoreFocus(trigger: Element | null) {
  if (!(trigger instanceof HTMLElement)) return;
  const row = trigger.closest<HTMLElement>("[data-row]")?.dataset.row;
  requestAnimationFrame(() => {
    if (document.activeElement && document.activeElement !== document.body) return;
    if (trigger.isConnected) trigger.focus();
    if (document.activeElement === trigger || (row && focusRow(row))) return;
    document.querySelector<HTMLElement>('[role="tab"][aria-selected="true"]')?.focus();
  });
}

/** Owns the session, the view held by the address, the data of the year and the feedback. Each tab owns its forms. */
export default function AnnualLedger({ initialYear }: { initialYear: number }) {
  const returns = useRefreshOnReturn();
  const view = useLedgerView(initialYear);
  const [session, setSession] = useState<Session | null>(null);
  const [loaded, setLoaded] = useState<YearData & { key: string } | null>(null);
  const [changes, setChanges] = useState(0);
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<{ kind: "error" | "done"; text: string } | null>(null);
  /** The year being typed, as long as it is not a whole year. */
  const [yearText, setYearText] = useState<string | null>(null);

  const workspaces = session?.workspaces ?? [];
  const workspaceId = (workspaces.find((item) => item.workspace_id === view.workspaceId) ?? workspaces[0])?.workspace_id ?? "";
  const { year } = view;
  const key = `${workspaceId}/${year}`;
  const shownKey = useRef(key);
  useEffect(() => { shownKey.current = key; }, [key]);
  const data = loaded?.key === key ? loaded : EMPTY;

  useEffect(() => {
    const controller = new AbortController();
    requestJson<Session>("/api/auth/session", "GET", undefined, controller.signal).then(setSession).catch((cause) => {
      if (!controller.signal.aborted) setFeedback({ kind: "error", text: cause instanceof Error ? cause.message : "Impossible de charger la session." });
    });
    return () => controller.abort();
  }, [returns]);

  useEffect(() => {
    if (!workspaceId) return;
    const controller = new AbortController();
    loadYear(workspaceId, year, controller.signal).then((next) => setLoaded({ key: `${workspaceId}/${year}`, ...next })).catch((cause) => {
      if (!controller.signal.aborted) setFeedback({ kind: "error", text: cause instanceof Error ? cause.message : "Impossible de charger le registre." });
    });
    return () => controller.abort();
  }, [workspaceId, year, returns]);

  const run: Ledger["run"] = (task) => {
    const trigger = document.activeElement;
    setBusy(true);
    setFeedback(null);
    void (async () => {
      try {
        const text = await task();
        setChanges((count) => count + 1);
        const next = await loadYear(workspaceId, year);
        if (shownKey.current === key) setLoaded({ key, ...next });
        setFeedback(text ? { kind: "done", text } : null);
      } catch (cause) {
        setFeedback({ kind: "error", text: cause instanceof Error ? cause.message : "L’opération n’a pas abouti." });
      } finally {
        setBusy(false);
        restoreFocus(trigger);
      }
    })();
  };

  const attempt: Ledger["attempt"] = (task) => {
    setFeedback(null);
    void (async () => task())().catch((cause) => setFeedback({ kind: "error", text: cause instanceof Error ? cause.message : "L’opération n’a pas abouti." }));
  };

  if (!session) return feedback ? <p role="alert" className="ledger-error">{feedback.text}</p> : <p role="status">Chargement du compte…</p>;
  if (!workspaceId) return <p role="alert">Aucun espace de comptabilité n’est associé à ce compte.</p>;

  const buildings = session.buildings.filter((building) => building.workspace_id === workspaceId);
  const used = new Set([view.buildingId, ...data.entries.map((entry) => entry.buildingRef), ...data.invoices.map((invoice) => invoice.buildingId)]);
  const buildingId = buildings.some((building) => building.building_id === view.buildingId) ? view.buildingId : "";
  const shown = (ref: string | null) => !buildingId || ref === buildingId;
  const ledger: Ledger = {
    workspaceId, year, buildingId, buildings, busy, run, attempt,
    projects: session.projects.filter((project) => project.workspace_id === workspaceId),
    categories: data.categories,
    loading: loaded?.key !== key,
    revision: `${returns}/${changes}`,
    linkedRow: view.linkedRow,
    propertyName: (ref) => buildings.find((building) => building.building_id === ref)?.building_label ?? "Bien inconnu",
  };
  const filter = (next: Parameters<typeof view.update>[0]) => { setFeedback(null); view.update(next); };

  return <>
    <div className="ledger-bar">
      {workspaces.length > 1 && <label>Espace de travail<select value={workspaceId} disabled={busy} onChange={(event) => filter({ espace: event.target.value, bien: "" })}>
        {workspaces.map((workspace) => <option key={workspace.workspace_id} value={workspace.workspace_id}>{workspace.workspace_name}</option>)}
      </select></label>}
      <label>Année fiscale<input type="number" min="1900" max="2200" step="1" value={yearText ?? year} disabled={busy} onBlur={() => setYearText(null)} onChange={(event) => {
        const whole = isLedgerYear(event.target.value);
        setYearText(whole ? null : event.target.value);
        if (whole) filter({ annee: Number(event.target.value) });
      }} /></label>
      <label>Bien affiché<select value={buildingId} disabled={busy} onChange={(event) => filter({ bien: event.target.value })}>
        <option value="">Tous les biens</option>
        {buildings.filter((building) => building.active || used.has(building.building_id)).map((building) => <option key={building.building_id} value={building.building_id}>{buildingAddress(building)}</option>)}
      </select></label>
    </div>
    <LedgerTabs current={view.tab} counts={{ revue: data.notes.filter((note) => note.status === "open").length }} onSelect={(tab) => { setFeedback(null); if (tab !== view.tab) view.update({ onglet: tab }, "pushState"); }} />
    <div className="ledger-feedback">
      {feedback?.kind === "error" && <p role="alert" className="ledger-error">{feedback.text}</p>}
      <p role="status">{busy ? "Enregistrement…" : feedback?.kind === "done" ? feedback.text : ""}</p>
    </div>
    {/* Every tab stays mounted, so a half-filled form is still there when coming back to it. */}
    <div role="tabpanel" id="panel-ecritures" aria-labelledby="tab-ecritures" hidden={view.tab !== "ecritures"}>
      <EntriesTab key={key} entries={data.entries.filter((entry) => shown(entry.buildingRef))} ledger={ledger} />
    </div>
    <div role="tabpanel" id="panel-factures" aria-labelledby="tab-factures" hidden={view.tab !== "factures"}>
      <InvoicesTab key={workspaceId} invoices={data.invoices.filter((invoice) => shown(invoice.buildingId))} ledger={ledger} />
    </div>
    <div role="tabpanel" id="panel-revue" aria-labelledby="tab-revue" hidden={view.tab !== "revue"}>
      <ReviewNotesTab key={key} notes={data.notes} entries={data.entries} invoices={data.invoices} ledger={ledger} />
    </div>
    <div role="tabpanel" id="panel-reglages" aria-labelledby="tab-reglages" hidden={view.tab !== "reglages"}>
      <SettingsTab key={key} yearEntries={data.entries} ledger={ledger} />
    </div>
  </>;
}
