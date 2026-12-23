"use client";

import { useState } from "react";
import type { FormEvent } from "react";
import { allocationProblem, MAX_ALLOCATIONS, unallocatedCents } from "../../../../packages/domain/src/allocations.js";
import { formatEuroCents, parseEuroToCents } from "../../../../packages/domain/src/money.js";
import { centsInput, requestJson } from "../request-json";
import type { Category, Entry, Ledger } from "./ledger-types";

export type AllocationRow = { key: string; categoryCode: string; amount: string };

const newRow = (categoryCode = "", amount = ""): AllocationRow => ({ key: crypto.randomUUID(), categoryCode, amount });

/** Two rows to start with: the current category takes the whole amount, the next one is to fill. */
export function initialAllocationRows(entry: Pick<Entry, "amountCents" | "categoryCode" | "allocations"> | null): AllocationRow[] {
  if (entry?.allocations?.length) return entry.allocations.map((part) => newRow(part.categoryCode, centsInput(part.amountCents)));
  return [newRow(entry?.categoryCode ?? "", entry ? centsInput(entry.amountCents) : ""), newRow()];
}

function centsOrZero(text: string) {
  try { return text.trim() ? parseEuroToCents(text) : 0; } catch { return 0; }
}

/** The parts to send, or the reason they cannot split the total. */
export function allocationsFromRows(totalCents: number, rows: AllocationRow[]) {
  const parts = rows.map((row) => ({ categoryCode: row.categoryCode, amountCents: parseEuroToCents(row.amount) }));
  const problem = allocationProblem(totalCents, parts);
  if (problem) throw new Error(problem);
  return parts;
}

/** One category and one amount per row. The rest to share follows each keystroke; nothing is rounded. */
export function AllocationFields({ totalCents, categories, rows, onChange }: {
  totalCents: number; categories: Category[]; rows: AllocationRow[]; onChange: (rows: AllocationRow[]) => void;
}) {
  const left = unallocatedCents(totalCents, rows.map((row) => ({ amountCents: centsOrZero(row.amount) })));
  const change = (key: string, field: "categoryCode" | "amount", value: string) => onChange(rows.map((row) => row.key === key ? { ...row, [field]: value } : row));
  return <fieldset className="allocation-fields">
    <legend>Répartition sur plusieurs rubriques</legend>
    <ol>{rows.map((row, index) => <li key={row.key}>
      <label>Rubrique {index + 1}<select value={row.categoryCode} onChange={(event) => change(row.key, "categoryCode", event.target.value)} required>
        <option value="">Choisir</option>
        {row.categoryCode && !categories.some((category) => category.code === row.categoryCode) && <option value={row.categoryCode}>{row.categoryCode} (à remplacer)</option>}
        {categories.map((category) => <option key={category.code} value={category.code}>{category.label}</option>)}
      </select></label>
      <label>Montant {index + 1} (€)<input value={row.amount} inputMode="decimal" required maxLength={32} onChange={(event) => change(row.key, "amount", event.target.value)} /></label>
      {rows.length > 2 && <button type="button" className="secondary-button" aria-label={`Retirer la rubrique ${index + 1}`} onClick={() => onChange(rows.filter((item) => item.key !== row.key))}>Retirer</button>}
    </li>)}</ol>
    <div className="button-row">
      {rows.length < MAX_ALLOCATIONS && <button type="button" className="secondary-button" onClick={() => onChange([...rows, newRow("", left > 0 ? centsInput(left) : "")])}>Ajouter une rubrique</button>}
    </div>
    <p aria-live="polite">{left === 0 ? `Les parts font bien ${formatEuroCents(totalCents)}.`
      : left > 0 ? `Reste à répartir : ${formatEuroCents(left)} sur ${formatEuroCents(totalCents)}.`
        : `Les parts dépassent le total de ${formatEuroCents(-left)}.`}</p>
  </fieldset>;
}

/** Splits an entry, a generated one included, or changes or removes its split. */
export function EntryAllocationForm({ entry, ledger, onClose }: { entry: Entry; ledger: Ledger; onClose: () => void }) {
  const { workspaceId, busy, run } = ledger;
  const [rows, setRows] = useState(() => initialAllocationRows(entry));
  const categories = ledger.categories.filter((category) => category.entryType === entry.entryType);
  /** @param parts called inside the action, so that a split that does not add up is reported like a refusal */
  const send = (parts: () => Array<{ categoryCode: string; amountCents: number }>, done: string) => run(async () => {
    await requestJson(`/api/accounting/entries/${encodeURIComponent(entry.id)}/allocations`, "PUT", { workspaceId, allocations: parts() });
    onClose();
    return done;
  });

  function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    send(() => allocationsFromRows(entry.amountCents, rows), "Répartition enregistrée. L’écriture est à vérifier.");
  }

  return <form className="ledger-bar" aria-label={`Répartir : ${entry.description}`} onSubmit={save}>
    <AllocationFields totalCents={entry.amountCents} categories={categories} rows={rows} onChange={setRows} />
    <div className="button-row">
      <button disabled={busy}>{busy ? "Enregistrement…" : "Enregistrer la répartition"}</button>
      {Boolean(entry.allocations?.length) && <button type="button" className="secondary-button" disabled={busy}
        onClick={() => send(() => [], "Répartition retirée. Choisissez la catégorie de l’écriture.")}>Retirer la répartition</button>}
      <button type="button" className="secondary-button" onClick={onClose}>Annuler</button>
    </div>
  </form>;
}
