import type { FormEvent } from "react";
import { parseEuroToCents, parseTaxRate } from "../../../../packages/domain/src/money.js";
import { lineAmounts, LinesTotalCheck } from "../invoice-lines";
import { reviewStatusLabel } from "../ledger-format";
import { centsInput, requestJson } from "../request-json";
import type { AccountingInvoice, InvoiceLine, Ledger } from "./ledger-types";

/** What was read in the document: the text, and the lines to check one by one. */
export default function InvoiceOcrReview({ invoice, ledger: { workspaceId, busy, run } }: { invoice: AccountingInvoice; ledger: Ledger }) {
  function saveLine(event: FormEvent<HTMLFormElement>, line: InvoiceLine) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    const text = (name: string) => String(data.get(name)).trim();
    const euros = (name: string) => text(name) ? parseEuroToCents(text(name)) : null;
    run(async () => {
      await requestJson(`/api/accounting/invoices/${encodeURIComponent(invoice.id)}/lines/${encodeURIComponent(line.id)}`, "PATCH", {
        workspaceId, description: text("description"), quantity: text("quantity") || null, unit: text("unit") || null,
        unitPriceCents: euros("unitPrice"), amountBasis: text("amountBasis"), taxRateBasisPoints: parseTaxRate(text("taxRate")),
        taxAmountCents: euros("taxAmount"), lineTotalCents: euros("lineTotal"), reviewStatus: text("reviewStatus"),
      });
      return "Ligne de la facture enregistrée.";
    });
  }

  if (!invoice.ocrText && !invoice.ocrLines.length) return <p>Aucun texte n’a été lu dans cette facture.</p>;
  return <details>
    <summary>Lignes lues : {invoice.ocrLines.length}, {invoice.ocrLines.some((line) => line.reviewStatus === "needs_review") ? "à vérifier" : "vérifiées"}</summary>
    {invoice.ocrText && <details><summary>Extrait du texte OCR reconnu</summary><pre className="invoice-ocr-text">{invoice.ocrText.slice(0, 6000)}{invoice.ocrText.length > 6000 ? "…" : ""}</pre></details>}
    <LinesTotalCheck lines={invoice.ocrLines} totalCents={invoice.totalCents} />
    {invoice.ocrLines.map((line) => <details key={line.id}>
      <summary>Page {line.sourcePage ?? "?"} · {line.description} · {lineAmounts(line)} · {reviewStatusLabel(line.reviewStatus)}</summary>
      <form className="ledger-bar" onSubmit={(event) => saveLine(event, line)}>
        <label>Désignation<input name="description" defaultValue={line.description} required maxLength={500} /></label>
        <label>Quantité<input name="quantity" inputMode="decimal" defaultValue={line.quantity ?? ""} /></label>
        <label>Unité<input name="unit" defaultValue={line.unit ?? ""} maxLength={50} /></label>
        <label>Prix unitaire (€)<input name="unitPrice" inputMode="decimal" defaultValue={centsInput(line.unitPriceCents)} /></label>
        <label>Total ligne (€)<input name="lineTotal" inputMode="decimal" defaultValue={centsInput(line.lineTotalCents)} /></label>
        <label>Base<select name="amountBasis" defaultValue={line.amountBasis}><option value="unknown">À préciser</option><option value="before_tax">HT</option><option value="after_tax">TTC</option></select></label>
        <label>Taxe (%)<input name="taxRate" inputMode="decimal" defaultValue={line.taxRateBasisPoints === null ? "" : String(line.taxRateBasisPoints / 100).replace(".", ",")} /></label>
        <label>Montant taxe (€)<input name="taxAmount" inputMode="decimal" defaultValue={centsInput(line.taxAmountCents)} /></label>
        <label>Statut<select name="reviewStatus" defaultValue={line.reviewStatus}><option value="needs_review">À vérifier</option><option value="confirmed">Vérifiée</option><option value="excluded">Exclue</option></select></label>
        <button disabled={busy}>Enregistrer la ligne</button>
      </form>
    </details>)}
  </details>;
}
