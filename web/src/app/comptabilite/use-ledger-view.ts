"use client";

import { useSearchParams } from "next/navigation";
import { useSyncExternalStore } from "react";
import type { LedgerTab } from "../ledger-format";

export const LEDGER_TABS: Array<{ id: LedgerTab; label: string }> = [
  { id: "ecritures", label: "Écritures" }, { id: "factures", label: "Factures" }, { id: "revue", label: "Revue" }, { id: "reglages", label: "Réglages" },
];

export function isLedgerYear(text: string | null): text is string {
  return text !== null && /^\d{4}$/.test(text) && Number(text) >= 1900 && Number(text) <= 2200;
}

const CHANGED = "ledger-view";

function subscribe(onChange: () => void) {
  window.addEventListener("popstate", onChange);
  window.addEventListener(CHANGED, onChange);
  return () => {
    window.removeEventListener("popstate", onChange);
    window.removeEventListener(CHANGED, onChange);
  };
}

/**
 * The address of the page is the only place that holds the tab, the year and the property, so a reload or a link restores them.
 * It is read from the browser: useSearchParams misses a change made while Next still loads the page after « Back ».
 * The hook stays for links followed inside the app, which fire no event.
 */
export function useLedgerView(currentYear: number) {
  const nextParams = useSearchParams();
  const params = new URLSearchParams(useSyncExternalStore(subscribe, () => window.location.search, () => `?${nextParams}`));
  const year = params.get("annee");

  function update(changes: { onglet?: LedgerTab; annee?: number; bien?: string; espace?: string }, history: "pushState" | "replaceState" = "replaceState") {
    const next = new URLSearchParams(window.location.search);
    next.delete("ligne");
    for (const [name, value] of Object.entries(changes)) {
      if (value) next.set(name, String(value));
      else next.delete(name);
    }
    window.history[history](null, "", `?${next}`);
    window.dispatchEvent(new Event(CHANGED));
  }

  return {
    tab: LEDGER_TABS.find((item) => item.id === params.get("onglet"))?.id ?? "ecritures",
    year: isLedgerYear(year) ? Number(year) : currentYear,
    buildingId: params.get("bien") ?? "",
    workspaceId: params.get("espace"),
    linkedRow: params.get("ligne"),
    update,
  };
}
