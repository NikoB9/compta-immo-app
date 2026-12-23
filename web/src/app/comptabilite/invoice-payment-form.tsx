"use client";

import { useState } from "react";
import type { FormEvent } from "react";
import { parseEuroToCents } from "../../../../packages/domain/src/money.js";
import type { DuplicateNotice } from "@/server/ledger/duplicates";
import DuplicateWarning, { duplicateFrom, isDuplicateConfirmed } from "../duplicate-warning";
import { PayerSelect } from "../invoice-actions";
import { localToday } from "../ledger-format";
import { centsInput, requestJson } from "../request-json";
import { attemptKey, forgetAttempt } from "../attempt-key";
import { AllocationFields, allocationsFromRows, initialAllocationRows, type AllocationRow } from "./allocation-fields";
import type { AccountingInvoice, Ledger } from "./ledger-types";

export default function InvoicePaymentForm({ invoice, remainingCents, ledger, onClose }: { invoice: AccountingInvoice; remainingCents: number; ledger: Ledger; onClose: () => void }) {
  const { workspaceId, year, categories, busy, run } = ledger;
  const [duplicate, setDuplicate] = useState<DuplicateNotice | null>(null);
  const [amountText, setAmountText] = useState(centsInput(remainingCents));
  /** null while the payment goes to a single category. */
  const [split, setSplit] = useState<AllocationRow[] | null>(null);
  const expenseCategories = categories.filter((category) => category.entryType === "expense");
  const amountCents = (() => { try { return parseEuroToCents(amountText); } catch { return 0; } })();

  function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    const confirmDuplicate = isDuplicateConfirmed(event);
    setDuplicate(null);
    run(async () => {
      const amountCents = parseEuroToCents(amountText);
      if (amountCents <= 0) throw new Error("Saisissez un montant payé positif.");
      const payment = {
        workspaceId, paidOn: String(data.get("paidOn")), amountCents, paidBy: String(data.get("paidBy")),
        ...split ? { categoryCode: null, allocations: allocationsFromRows(amountCents, split) } : { categoryCode: String(data.get("categoryCode")) || null },
      };
      const storageKey = `compta:invoice-payment:${invoice.id}`;
      try {
        await requestJson(`/api/accounting/invoices/${encodeURIComponent(invoice.id)}/payments`, "POST", {
          ...payment, idempotencyKey: attemptKey(storageKey, JSON.stringify(payment)), confirmDuplicate,
        });
      } catch (cause) {
        const found = duplicateFrom(cause);
        if (!found) throw cause;
        setDuplicate(found);
        return "";
      }
      forgetAttempt(storageKey);
      onClose();
      const paidYear = Number(payment.paidOn.slice(0, 4));
      return `Paiement enregistré. La dépense est à vérifier dans les écritures${paidYear === year ? "" : ` de ${paidYear}`}.`;
    });
  }

  return <form className="ledger-bar" aria-label={`Paiement de la facture ${invoice.supplierName}`} onSubmit={save} onChange={() => setDuplicate(null)}>
    <label>Date de paiement<input name="paidOn" type="date" defaultValue={localToday()} required autoFocus /></label>
    <label>Montant payé (€)<input name="paidAmount" inputMode="decimal" value={amountText} onChange={(event) => setAmountText(event.target.value)} required /></label>
    <PayerSelect />
    {!split && <label>Catégorie à classer<select name="categoryCode" defaultValue=""><option value="">À choisir ensuite</option>{expenseCategories.map((category) => <option key={category.code} value={category.code}>{category.label}</option>)}</select></label>}
    <label className="checkbox-label"><input type="checkbox" checked={split !== null} onChange={(event) => setSplit(event.target.checked ? initialAllocationRows({ amountCents, categoryCode: null }) : null)} /> Répartir sur plusieurs rubriques</label>
    {split && <AllocationFields totalCents={amountCents} categories={expenseCategories} rows={split} onChange={setSplit} />}
    <div className="button-row">
      <button disabled={busy}>{busy ? "Enregistrement…" : "Enregistrer le paiement"}</button>
      <button type="button" className="secondary-button" onClick={onClose}>Annuler</button>
    </div>
    {duplicate && <DuplicateWarning workspaceId={workspaceId} duplicate={duplicate} busy={busy} onDismiss={() => setDuplicate(null)} />}
  </form>;
}
