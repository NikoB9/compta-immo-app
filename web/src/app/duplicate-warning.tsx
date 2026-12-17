"use client";

import { useEffect, useRef } from "react";
import { formatEuroCents } from "../../../packages/domain/src/money.js";
import type { DuplicateNotice } from "@/server/ledger/duplicates";
import { frenchDate, ledgerUrl } from "./ledger-format";
import { RequestError } from "./request-json";

export function duplicateFrom(error: unknown) {
  return error instanceof RequestError ? error.body.duplicate as DuplicateNotice | undefined ?? null : null;
}

/** The confirmation submits the form around it again, so it always sends what the form shows. */
export const isDuplicateConfirmed = (event: { nativeEvent: Event }) =>
  ((event.nativeEvent as SubmitEvent).submitter as HTMLButtonElement | null)?.value === "confirm-duplicate";

export default function DuplicateWarning({ duplicate, workspaceId, busy, onDismiss }: { duplicate: DuplicateNotice; workspaceId: string; busy: boolean; onDismiss: () => void }) {
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => { box.current?.focus(); }, [duplicate]);
  const invoice = duplicate.kind === "invoice";
  return <div className="duplicate-warning" role="alert" tabIndex={-1} ref={box}>
    <p><strong>{invoice
      ? duplicate.reason === "file" ? "Ce fichier est déjà enregistré comme facture." : "Une facture du même fournisseur, avec le même numéro et le même total, est déjà enregistrée."
      : "Une dépense du même montant est déjà inscrite pour ce bien à une date proche. Le paiement serait compté deux fois."}</strong></p>
    <p>{invoice
      ? <>{duplicate.supplierName}{duplicate.invoiceNumber ? ` · ${duplicate.invoiceNumber}` : ""}{duplicate.invoiceDate ? ` · ${frenchDate(duplicate.invoiceDate)}` : ""} · {formatEuroCents(duplicate.totalCents)}</>
      : <>{duplicate.description} · {frenchDate(duplicate.occurredOn)} · {formatEuroCents(duplicate.amountCents)}</>}</p>
    <p><a href={ledgerUrl({ tab: invoice ? "factures" : "ecritures", year: duplicate.year, row: duplicate.id, workspaceId })} target="_blank" rel="noreferrer">
      {invoice ? "Voir la facture déjà enregistrée" : "Voir la dépense déjà inscrite"}</a></p>
    <div className="button-row">
      <button name="duplicate" value="confirm-duplicate" disabled={busy}>{invoice ? "Ajouter quand même" : "Enregistrer quand même"}</button>
      <button type="button" className="secondary-button" disabled={busy} onClick={onDismiss}>Ne pas ajouter</button>
    </div>
  </div>;
}
