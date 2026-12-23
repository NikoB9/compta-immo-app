import type { KeyboardEvent } from "react";
import type { LedgerTab } from "../ledger-format";
import { LEDGER_TABS } from "./use-ledger-view";

/** @param counts shown after the label of a tab, when above zero */
export default function LedgerTabs({ current, counts = {}, onSelect }: {
  current: LedgerTab; counts?: Partial<Record<LedgerTab, number>>; onSelect: (tab: LedgerTab) => void;
}) {
  function move(event: KeyboardEvent<HTMLButtonElement>, index: number) {
    const last = LEDGER_TABS.length - 1;
    const target = { ArrowRight: index === last ? 0 : index + 1, ArrowLeft: index === 0 ? last : index - 1, Home: 0, End: last }[event.key];
    if (target === undefined) return;
    event.preventDefault();
    onSelect(LEDGER_TABS[target].id);
    document.getElementById(`tab-${LEDGER_TABS[target].id}`)?.focus();
  }
  return <div className="ledger-tabs" role="tablist" aria-label="Rubriques de la comptabilité">
    {LEDGER_TABS.map((tab, index) => <button key={tab.id} type="button" role="tab" id={`tab-${tab.id}`} aria-controls={`panel-${tab.id}`}
      aria-selected={tab.id === current} tabIndex={tab.id === current ? 0 : -1} onClick={() => onSelect(tab.id)} onKeyDown={(event) => move(event, index)}>{tab.label}{counts[tab.id] ? ` (${counts[tab.id]})` : ""}</button>)}
  </div>;
}
