"use client";

import { useState, type FormEvent } from "react";
import { formatEuroCents } from "../../../../packages/domain/src/money.js";
import { describePot, mandateCeilings } from "../../../../packages/domain/src/pot-overview.js";
import type { reconcileDebours } from "../../../../packages/domain/src/reconcile-debours.js";
import { frenchDate } from "../ledger-format";
import { centsInput } from "../request-json";
import InvoiceAllocations, { allocationTotal, checkAll, type AllocationChoice } from "./invoice-allocations";
import type { Mandate, Movement } from "./project-detail";

export type PotSummary = ReturnType<typeof reconcileDebours>;
/** The color belongs to the meaning, so a part keeps its color when another one is missing. */
type Part = { label: string; cents: number; tone: "mandatary" | "due" | "owner" | "other" | "rest" | "blocked" };

/** A bar for the proportions, above a list that carries every name and amount. */
function SplitBar({ title, parts }: { title: string; parts: Part[] }) {
  const total = parts.reduce((sum, part) => sum + part.cents, 0);
  const share = (cents: number) => total ? `${Math.round(cents / total * 100)} %` : "0 %";
  const summary = parts.map((part) => `${part.label} ${formatEuroCents(part.cents)}`).join(", ");
  return <>
    <div className="split-bar" role="img" aria-label={`${title} : ${summary}`}>
      {parts.filter((part) => part.cents > 0).map((part) => <span key={part.label} className={`tone-${part.tone}`} style={{ flexGrow: part.cents }}
        title={`${part.label} : ${formatEuroCents(part.cents)} (${share(part.cents)})`} />)}
    </div>
    <ul className="split-list">{parts.map((part) => <li key={part.label}>
      <span className={`split-key tone-${part.tone}`} aria-hidden="true" />{part.label}
      <strong>{formatEuroCents(part.cents)}</strong>
    </li>)}</ul>
  </>;
}

/**
 * Every invoice still to reimburse is checked, so the reimbursement is linked to the payments it settles.
 * When they add up to more than is owed, an advance or an older reimbursement already covers part of them, and the person picks.
 */
function ReimbursementForm({ owed, choices, today, busy, onSubmit }: {
  owed: number; choices: AllocationChoice[]; today: string; busy: boolean; onSubmit: (event: FormEvent<HTMLFormElement>) => void;
}) {
  const [allocations, setAllocations] = useState(() => choices.reduce((sum, choice) => sum + choice.suggestedCents, 0) <= owed ? checkAll(choices) : {});
  const total = allocationTotal(allocations);
  const linked = Object.keys(allocations).length > 0;
  return <form className="ledger-bar" data-source="pot" onSubmit={onSubmit}>
    <input type="hidden" name="type" value="reimbursement" />
    <label>Date du remboursement<input name="occurredOn" type="date" defaultValue={today} required /></label>
    {choices.length > 0 && <InvoiceAllocations legend="Factures remboursées" suggestion="à rembourser" choices={choices} value={allocations} onChange={setAllocations} />}
    {!linked && <label>Montant remboursé (€)<input name="amount" inputMode="decimal" defaultValue={centsInput(owed)} required /></label>}
    {linked && total !== null && total > owed && <p role="note">Le total coché dépasse les {formatEuroCents(owed)} encore dus : une avance ou un remboursement plus ancien n’a pas été relié à ces factures. Vérifiez les montants avant d’enregistrer.</p>}
    <label>Preuve du remboursement<input name="proof" type="file" accept="application/pdf,image/jpeg,image/png,image/webp" /></label>
    <button disabled={busy}>Enregistrer le remboursement</button>
  </form>;
}

export default function PotOverview({ projectId, projectName, summary, mandates, payments, unpaidCents, reimbursable, canEdit, canAdd, busy, today, feedback, onMovement, onPaidByOwner }: {
  projectId: string; projectName: string; summary: PotSummary; mandates: Mandate[] | null; payments: Movement[]; unpaidCents: number; reimbursable: AllocationChoice[];
  canEdit: boolean; canAdd: boolean; busy: boolean; today: string; feedback: { kind: "success" | "error"; text: string } | null;
  onMovement: (event: FormEvent<HTMLFormElement>) => void; onPaidByOwner: (invoiceId: string, paymentId: string) => void;
}) {
  const { validated, pending } = mandateCeilings(mandates ?? [], today);
  const pot = describePot(summary, validated, payments);
  const mandataryPayments = payments.filter((payment) => payment.paidBy === "mandatary");
  const owed = summary.ownerOwesMandataryCents;
  const held = summary.mandataryOwesOwnerCents;
  const spending: Part[] = [
    { label: "Payé par le propriétaire, hors débours", cents: summary.supplierPaymentsFromOwnerCents, tone: "owner" },
    { label: "Payé par le mandataire, en débours", cents: summary.supplierPaymentsFromMandataryCents, tone: "mandatary" },
    { label: "Payé par un tiers", cents: summary.supplierPaymentsFromOtherCents, tone: "other" },
    { label: "Factures restant à payer", cents: unpaidCents, tone: "rest" },
  ];

  return <section className="ledger-panel" aria-labelledby="debours-balance-title">
    <h2 id="debours-balance-title">Situation du pot de débours — {projectName}</h2>
    <div aria-live="polite">
      <p className="pot-verdict">{owed > 0
        ? <>Le propriétaire doit <strong>{formatEuroCents(owed)}</strong> au mandataire.</>
        : held > 0
          ? <>Le mandataire détient encore <strong>{formatEuroCents(held)}</strong> au propriétaire. Cette somme reste à dépenser ou à rendre.</>
          : <>Les comptes sont à jour. Personne ne doit d’argent.</>}</p>
      {feedback && <p role={feedback.kind === "error" ? "alert" : "status"} className={feedback.kind === "error" ? "ledger-error" : undefined}>{feedback.text}</p>}
    </div>

    {owed > 0 && mandataryPayments.length > 0 && <div className="pot-reason">
      <p>Pourquoi ? Ces factures sont enregistrées comme payées par le mandataire avec son argent{summary.advancesAndReimbursementsCents > 0 ? `, et il n’a reçu que ${formatEuroCents(summary.advancesAndReimbursementsCents)}` : ""}.</p>
      <ul>{mandataryPayments.map((payment) => <li key={payment.id}>
        {payment.supplierName ?? "Sans facture"} : {formatEuroCents(payment.amountCents)} le {frenchDate(payment.occurredOn)}{" "}
        {canEdit && payment.invoiceId && payment.paymentId && <button type="button" className="secondary-button" disabled={busy}
          aria-label={`Le propriétaire a payé les ${formatEuroCents(payment.amountCents)} du ${frenchDate(payment.occurredOn)}`}
          onClick={() => onPaidByOwner(payment.invoiceId!, payment.paymentId!)}>Non, le propriétaire a payé</button>}
        {canEdit && !payment.paymentId && "Ancien paiement, sans payeur enregistré. Si le propriétaire a payé, annulez-le dans « Mouvements », puis saisissez-le à nouveau."}
      </li>)}</ul>
      {canAdd && <details>
        <summary>Le mandataire a été remboursé</summary>
        <ReimbursementForm key={`${owed}:${reimbursable.map((choice) => `${choice.id}=${choice.suggestedCents}`).join()}`}
          owed={owed} choices={reimbursable} today={today} busy={busy} onSubmit={onMovement} />
      </details>}
    </div>}

    <h3>Ce que le mandat autorise</h3>
    {!pot.ceiling
      ? <p>{mandates ? "Aucun mandat validé." : "Le plafond s’affiche après le chargement des mandats."} Dépensé par le mandataire : <strong>{formatEuroCents(pot.usedCents)}</strong>.</p>
      : <>
        <p>Plafond validé : <strong>{formatEuroCents(pot.ceiling.totalCents)}</strong>. Utilisé : <strong>{formatEuroCents(pot.usedCents)}</strong>. Reste disponible : <strong>{formatEuroCents(pot.ceiling.availableCents)}</strong>.</p>
        {pot.ceiling.exceededCents > 0 && <p role="alert" className="ledger-error">Le plafond est dépassé de {formatEuroCents(pot.ceiling.exceededCents)}.</p>}
        <SplitBar title="Utilisation du mandat" parts={[
          { label: "Dépensé et déjà remboursé ou avancé", cents: pot.settledCents, tone: "mandatary" },
          { label: "Dépensé et à rembourser", cents: pot.toReimburseCents, tone: "due" },
          { label: "Disponible", cents: pot.ceiling.availableCents, tone: "rest" },
          ...(pot.ceiling.notInForceCents > 0 ? [{ label: "Non utilisable, mandat expiré ou pas encore en vigueur", cents: pot.ceiling.notInForceCents, tone: "blocked" } as const] : []),
        ]} />
      </>}
    {validated.length > 0 && <ul>{validated.map(({ mandate, ceilingCents, inForce, effectiveOn, expiresOn }) => <li key={mandate.id}>
      <a href={`/api/projects/${encodeURIComponent(projectId)}/mandates/${encodeURIComponent(mandate.id)}/pdf?inline=1`} target="_blank" rel="noreferrer">{mandate.title}</a> : {formatEuroCents(ceilingCents ?? 0)}, {mandate.status === "signed" ? "signé par les deux parties" : "montant validé"}{!inForce && (effectiveOn > today ? `, en vigueur à partir du ${effectiveOn}` : `, expiré le ${expiresOn}`)}
    </li>)}</ul>}
    {pending.length > 0 && <p>{pending.length === 1 ? "1 mandat n’est pas compté" : `${pending.length} mandats ne sont pas comptés`}, car le montant ou les signatures restent à valider. <a href="#project-mandates-title">Voir les mandats</a></p>}

    <h3>L’argent échangé avec le mandataire</h3>
    <div className="ledger-table" tabIndex={0} role="region" aria-label="L’argent échangé avec le mandataire"><table className="pot-account"><tbody>
      <tr><th scope="row">Avancé au mandataire</th><td>{formatEuroCents(summary.advancedCents)}</td></tr>
      <tr><th scope="row">Remboursé au mandataire</th><td>{formatEuroCents(summary.reimbursedCents)}</td></tr>
      {summary.supplierRefundsReceivedByMandataryCents > 0 && <tr><th scope="row">Remboursé par un fournisseur au mandataire</th><td>{formatEuroCents(summary.supplierRefundsReceivedByMandataryCents)}</td></tr>}
      <tr><th scope="row">Payé par le mandataire aux fournisseurs</th><td>{summary.supplierPaymentsFromMandataryCents > 0 && "− "}{formatEuroCents(summary.supplierPaymentsFromMandataryCents)}</td></tr>
      <tr><th scope="row">Rendu au propriétaire</th><td>{summary.returnedToOwnerCents > 0 && "− "}{formatEuroCents(summary.returnedToOwnerCents)}</td></tr>
      <tr><th scope="row">{owed > 0 ? "À rembourser au mandataire" : held > 0 ? "Encore chez le mandataire" : "Solde"}</th><td><strong>{formatEuroCents(owed || held)}</strong></td></tr>
    </tbody></table></div>
    {summary.paymentsAwaitingInvoiceCents > 0 && <p>{formatEuroCents(summary.paymentsAwaitingInvoiceCents)} payés par le mandataire n’ont pas de facture.</p>}

    <h3>Toutes les dépenses du chantier</h3>
    <p>Déjà payé : <strong>{formatEuroCents(summary.supplierPaymentsCents)}</strong>{summary.supplierRefundsCents > 0 && <>, dont {formatEuroCents(summary.supplierRefundsCents)} remboursés ensuite par les fournisseurs</>}.</p>
    <SplitBar title="Dépenses du chantier" parts={spending} />

    <details>
      <summary>Comment fonctionne le pot ?</summary>
      <p>Le mandat fixe le montant maximum que le mandataire peut dépenser pour le propriétaire. Seules les factures payées par le mandataire utilisent ce montant.</p>
      <p>Une facture payée par le propriétaire compte dans les dépenses du chantier, mais pas dans le pot. Une facture enregistrée sans paiement ne change rien au pot.</p>
      <p>Rembourser le mandataire solde la dette. Le montant utilisé du mandat ne redevient pas disponible.</p>
    </details>
    {!canEdit && <p role="note">Accès invité en lecture seule.</p>}
  </section>;
}
