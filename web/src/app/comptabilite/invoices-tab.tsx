"use client";

import { useEffect, useRef, useState } from "react";
import { formatEuroCents } from "../../../../packages/domain/src/money.js";
import { InvoiceCorrection, InvoicePayments } from "../invoice-actions";
import { useAiReader, useInvoiceReader } from "../invoice-reader";
import { frenchDate, reviewStatusLabel } from "../ledger-format";
import { requestJson } from "../request-json";
import InvoiceForm from "./invoice-form";
import InvoiceOcrReview from "./invoice-ocr-review";
import InvoicePaymentForm from "./invoice-payment-form";
import type { AccountingInvoice, Ledger } from "./ledger-types";
import ProjectLink from "./project-link";
import { focusRow, RecordRow, RecordTable, RowToggle } from "./record-table";

type DeletedInvoice = {
  id: string; supplierName: string; invoiceNumber: string | null; invoiceDate: string | null; totalCents: number; documentId: string; filename: string;
  deletedAt: string; buildingLabel: string;
};
const COLUMNS = [
  { key: "date", label: "Date" }, { key: "title", label: "Facture" }, { key: "property", label: "Bien" }, { key: "status", label: "Paiement" },
  { key: "amount", label: "Total" }, { key: "actions", label: "Actions" },
] as const;
const invoiceTitle = (invoice: AccountingInvoice) => [invoice.supplierName, invoice.invoiceNumber].filter(Boolean).join(" ");

export default function InvoicesTab({ invoices, ledger }: { invoices: AccountingInvoice[]; ledger: Ledger }) {
  const { workspaceId, year, busy, loading, run, revision, propertyName } = ledger;
  const reader = useInvoiceReader(workspaceId, useAiReader(workspaceId));
  const [adding, setAdding] = useState(false);
  const [open, setOpen] = useState<{ id: string; panel: "pay" | "more" } | null>(null);
  const [deleted, setDeleted] = useState<DeletedInvoice[] | "failed">([]);
  const addButton = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    const controller = new AbortController();
    requestJson<DeletedInvoice[]>(`/api/accounting/invoices/deleted?workspaceId=${encodeURIComponent(workspaceId)}`, "GET", undefined, controller.signal)
      .then(setDeleted).catch(() => { if (!controller.signal.aborted) setDeleted("failed"); });
    return () => controller.abort();
  }, [workspaceId, revision]);

  const toggle = (id: string, panel: "pay" | "more") => setOpen(open?.id === id && open.panel === panel ? null : { id, panel });
  const closeForm = () => { reader.reset(); setAdding(false); addButton.current?.focus(); };

  function remove(invoice: AccountingInvoice) {
    if (!window.confirm(`Supprimer la facture de ${invoice.supplierName} (${formatEuroCents(invoice.totalCents)}) ? Cette suppression sera bloquée si un paiement ou une écriture y est lié.`)) return;
    run(async () => {
      await requestJson(`/api/accounting/invoices/${encodeURIComponent(invoice.id)}`, "DELETE");
      setOpen(null);
      return "Facture supprimée. Son document reste conservé.";
    });
  }

  function restore(invoice: DeletedInvoice) {
    run(async () => {
      await requestJson(`/api/accounting/invoices/${encodeURIComponent(invoice.id)}`, "POST");
      return "Facture rétablie.";
    });
  }

  function row(invoice: AccountingInvoice) {
    const remainingCents = Math.max(0, invoice.totalCents - invoice.paidCents);
    const panel = open?.id === invoice.id ? open.panel : null;
    const name = invoiceTitle(invoice);
    return <RecordRow key={invoice.id} id={invoice.id} columns={COLUMNS} linked={ledger.linkedRow === invoice.id} cells={{
      date: invoice.invoiceDate ? frenchDate(invoice.invoiceDate) : "Sans date",
      title: <><span>{invoice.supplierName}{invoice.invoiceNumber && ` · ${invoice.invoiceNumber}`}</span>
        <a href={`/api/documents/${encodeURIComponent(invoice.documentId)}`} target="_blank" rel="noreferrer">{invoice.filename}</a></>,
      property: <>{propertyName(invoice.buildingId)}{invoice.unitRef && <small>{invoice.unitRef}</small>}</>,
      status: <>{remainingCents === 0 ? "Payée" : invoice.paidCents ? `Reste ${formatEuroCents(remainingCents)}` : "À payer"}
        {invoice.refundedCents ? <small>Remboursé {formatEuroCents(invoice.refundedCents)}</small> : null}</>,
      amount: formatEuroCents(invoice.totalCents),
      actions: <>{remainingCents > 0 && <RowToggle primary id={invoice.id} open={panel === "pay"} disabled={busy} name={`Payer : ${name}`} onToggle={() => toggle(invoice.id, "pay")}>Payer</RowToggle>}
        <RowToggle id={invoice.id} open={panel === "more"} name={`Plus d’actions : ${name}`} onToggle={() => toggle(invoice.id, "more")}>Plus</RowToggle></>,
    }} detail={panel === "pay" && remainingCents > 0 ? <InvoicePaymentForm invoice={invoice} remainingCents={remainingCents} ledger={ledger} onClose={() => { setOpen(null); focusRow(invoice.id); }} />
      : panel === "more" && <>
        <p>{reviewStatusLabel(invoice.reviewStatus)}. Payé {formatEuroCents(invoice.paidCents)} sur {formatEuroCents(invoice.totalCents)}.</p>
        <InvoicePayments invoiceId={invoice.id} workspaceId={workspaceId} payments={invoice.payments ?? []} busy={busy} run={run} />
        <ProjectLink ledger={ledger} source={{ documentId: invoice.documentId, buildingId: invoice.buildingId, invoiceId: invoice.id, projectId: invoice.projectId }} />
        <InvoiceOcrReview invoice={invoice} ledger={ledger} />
        <InvoiceCorrection invoice={invoice} lines={invoice.ocrLines} workspaceId={workspaceId} aiAvailable={reader.ai.available} busy={busy} run={run} />
        <button type="button" className="secondary-button" disabled={busy} onClick={() => remove(invoice)}>Supprimer la facture</button>
      </>} />;
  }

  return <section className="ledger-panel" aria-labelledby="invoices-title">
    <div className="panel-heading">
      <h2 id="invoices-title">Factures de {year}</h2>
      <button type="button" ref={addButton} aria-expanded={adding} disabled={!ledger.buildings.some((building) => building.active)} onClick={() => setAdding(!adding)}>Ajouter une facture</button>
    </div>
    {adding && <InvoiceForm ledger={ledger} reader={reader} onClose={closeForm} />}
    <p>Les factures plus anciennes encore à payer sont aussi affichées.</p>
    {invoices.length ? <RecordTable label={`Factures de ${year}`} columns={COLUMNS}>{invoices.map(row)}</RecordTable>
      : <p>{loading ? "Chargement des factures…" : "Aucune facture de cette année ni facture plus ancienne à payer."}</p>}
    {deleted === "failed" ? <p role="alert" className="ledger-error">Impossible de charger les factures supprimées. Rechargez la page.</p> : <details>
      <summary>Factures supprimées ({deleted.length})</summary>
      {deleted.length ? <ul>{deleted.map((invoice) => <li key={invoice.id}>
        {invoice.supplierName}{invoice.invoiceNumber ? ` · ${invoice.invoiceNumber}` : ""} · {formatEuroCents(invoice.totalCents)} · {invoice.buildingLabel} · supprimée le {new Date(invoice.deletedAt).toLocaleDateString("fr-FR")}
        {invoice.invoiceDate ? ` · facture du ${frenchDate(invoice.invoiceDate)}` : ""} · <a href={`/api/documents/${encodeURIComponent(invoice.documentId)}`} target="_blank" rel="noreferrer">{invoice.filename}</a>{" "}
        <button type="button" className="secondary-button" disabled={busy} onClick={() => restore(invoice)}>Rétablir</button>
      </li>)}</ul> : <p>Aucune facture supprimée.</p>}
    </details>}
  </section>;
}
