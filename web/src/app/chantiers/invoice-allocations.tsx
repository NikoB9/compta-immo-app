"use client";

import { formatEuroCents, parseEuroToCents } from "../../../../packages/domain/src/money.js";
import { frenchDate } from "../ledger-format";
import { centsInput } from "../request-json";

/** An invoice the movement can cover, with the amount proposed when it is checked. */
export type AllocationChoice = { id: string; supplierName: string; invoiceNumber: string | null; invoiceDate: string | null; suggestedCents: number };
/** The checked invoices and the amount typed for each. */
export type Allocations = Record<string, string>;

export const checkAll = (choices: AllocationChoice[]): Allocations =>
  Object.fromEntries(choices.map((choice) => [choice.id, centsInput(choice.suggestedCents)]));

/** The sum of the typed amounts, or null while one of them is not a valid amount. */
export function allocationTotal(allocations: Allocations) {
  let total = 0;
  for (const amount of Object.values(allocations)) {
    try { total += parseEuroToCents(amount); } catch { return null; }
  }
  return total;
}

function invoiceName(choice: AllocationChoice) {
  return `${choice.supplierName}${choice.invoiceNumber ? ` · ${choice.invoiceNumber}` : ""}`;
}

/** The invoices one movement covers. Each checked invoice gets its own amount, filled with what is left on it. */
export default function InvoiceAllocations({ legend, choices, suggestion, value, onChange }: {
  legend: string; choices: AllocationChoice[]; suggestion: string; value: Allocations;
  onChange: (next: Allocations, toggled: AllocationChoice, checked: boolean) => void;
}) {
  const total = allocationTotal(value);
  const checkedCount = Object.keys(value).length;
  return <fieldset className="invoice-allocations">
    <legend>{legend}</legend>
    {choices.length ? <ul>{choices.map((choice) => {
      const amount = value[choice.id];
      const name = invoiceName(choice);
      return <li key={choice.id}>
        <label className="checkbox-label"><input type="checkbox" name="allocationInvoiceId" value={choice.id} checked={amount !== undefined}
          onChange={(event) => {
            const next = { ...value };
            if (event.currentTarget.checked) next[choice.id] = centsInput(choice.suggestedCents);
            else delete next[choice.id];
            onChange(next, choice, event.currentTarget.checked);
          }} />
          {" "}{name}{choice.invoiceDate ? ` · ${frenchDate(choice.invoiceDate)}` : ""} — {suggestion} {formatEuroCents(choice.suggestedCents)}</label>
        {amount !== undefined && <label>Montant pour {name} (€)<input name={`allocationAmount:${choice.id}`} inputMode="decimal" value={amount} required
          onChange={(event) => onChange({ ...value, [choice.id]: event.currentTarget.value }, choice, true)} /></label>}
      </li>;
    })}</ul> : <p>Aucune facture à proposer.</p>}
    {checkedCount > 0 && <p>Total du mouvement : <output>{total === null ? "montant à corriger" : formatEuroCents(total)}</output>{checkedCount > 1 ? ` pour ${checkedCount} factures` : ""}</p>}
  </fieldset>;
}
