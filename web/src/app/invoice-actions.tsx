"use client";

import { useState } from "react";
import type { FormEvent } from "react";
import { formatEuroCents, parseEuroToCents } from "../../../packages/domain/src/money.js";
import { extractInvoiceLocally, extractInvoiceWithLiteLLM } from "./chantiers/invoice-ocr";
import { ocrPayload } from "./invoice-reader";
import { frenchDate } from "./ledger-format";
import { centsInput, RequestError, requestJson } from "./request-json";

export type EditableInvoice = { id: string; supplierName: string; invoiceNumber: string | null; invoiceDate: string | null; totalCents: number; documentId: string };
/** Runs a change, shows its message, then reloads what the page displays. */
export type RunAction = (task: () => Promise<string>) => void;

export function InvoiceCorrection({ invoice, lines, workspaceId, aiAvailable, busy, run }: { invoice: EditableInvoice; lines: Array<{ reviewStatus: string }>; workspaceId: string; aiAvailable: boolean; busy: boolean; run: RunAction }) {
  const [proposal, setProposal] = useState<EditableInvoice | null>(null);
  const [progress, setProgress] = useState("");
  const shown = proposal ?? invoice;

  /** Reads the stored document again and proposes the fields without applying them. Confirmed lines are kept, others are replaced. */
  function reread(withAi: boolean) {
    const keepLines = lines.some((line) => line.reviewStatus === "confirmed");
    if (!keepLines && lines.length && !window.confirm(`Relire le document remplace ses ${lines.length} ligne(s), y compris celles que vous avez corrigées ou exclues. Continuer ?`)) return;
    run(async () => {
      try {
        setProgress("Ouverture du document…");
        const response = await fetch(`/api/documents/${encodeURIComponent(invoice.documentId)}`, { cache: "no-store" });
        if (!response.ok) throw new Error("Le document d’origine est indisponible.");
        const blob = await response.blob();
        const file = new File([blob], "facture", { type: blob.type });
        if (withAi) setProgress("Lecture par l’agent IA…");
        const result = withAi ? await extractInvoiceWithLiteLLM(file, workspaceId) : await extractInvoiceLocally(file, setProgress);
        setProposal({
          ...invoice, supplierName: result.supplierName || invoice.supplierName, invoiceNumber: result.invoiceNumber || invoice.invoiceNumber,
          invoiceDate: result.invoiceDate || invoice.invoiceDate, totalCents: result.totalCents ?? invoice.totalCents,
        });
        if (keepLines) return "Document relu. Les lignes déjà confirmées sont conservées. Contrôlez les champs proposés, puis enregistrez.";
        await requestJson(`/api/accounting/invoices/${encodeURIComponent(invoice.id)}/ocr`, "POST", {
          workspaceId, ...ocrPayload(result, { supplierName: invoice.supplierName, invoiceNumber: invoice.invoiceNumber ?? "", invoiceDate: invoice.invoiceDate ?? "", totalCents: invoice.totalCents }),
        });
        return `Document relu, ${result.lines.length} ligne(s) détectée(s). Contrôlez les champs proposés dans « Corriger la facture », puis enregistrez.`;
      } finally { setProgress(""); }
    });
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    run(async () => {
      await requestJson(`/api/accounting/invoices/${encodeURIComponent(invoice.id)}`, "PATCH", {
        workspaceId,
        supplierName: String(data.get("supplierName")),
        invoiceNumber: String(data.get("invoiceNumber")),
        invoiceDate: String(data.get("invoiceDate")),
        totalCents: parseEuroToCents(String(data.get("total"))),
      });
      setProposal(null);
      return "Facture corrigée. Le libellé des écritures liées a suivi.";
    });
  }
  return <details>
    <summary>Corriger la facture</summary>
    <form className="ledger-bar" key={[shown.supplierName, shown.invoiceNumber, shown.invoiceDate, shown.totalCents].join("|")} onSubmit={submit}>
      <label>Fournisseur corrigé<input name="supplierName" defaultValue={shown.supplierName} required maxLength={300} /></label>
      <label>Numéro corrigé<input name="invoiceNumber" defaultValue={shown.invoiceNumber ?? ""} maxLength={120} /></label>
      <label>Date corrigée<input name="invoiceDate" type="date" defaultValue={shown.invoiceDate ?? ""} /></label>
      <label>Total corrigé (€)<input name="total" inputMode="decimal" defaultValue={centsInput(shown.totalCents)} required maxLength={32} /></label>
      <button disabled={busy}>Enregistrer la correction</button>
    </form>
    <div className="ledger-bar">
      <button type="button" className="secondary-button" disabled={busy} onClick={() => reread(false)}>Relire le document</button>
      {aiAvailable && <button type="button" className="secondary-button" disabled={busy} onClick={() => reread(true)}>Relire avec l’agent IA</button>}
    </div>
    {progress && <p role="status">{progress}</p>}
  </details>;
}

type LinkedReimbursements = { count: number; totalCents: number };
const REIMBURSEMENT_CHOICES = [
  { value: "unlink", label: "Garder les remboursements dans ce chantier, sans lien" },
  { value: "delete", label: "Supprimer les remboursements liés" },
  { value: "move", label: "Déplacer les remboursements avec la facture" },
] as const;

/**
 * Moves an invoice that already belongs to a project, or takes it out of the project.
 * Reimbursements to the mandatary linked to it are never changed silently: the person picks what they become.
 * The page may not know them, so the refusal of the server also brings the question.
 */
export function InvoiceProjectChange({ invoiceId, workspaceId, projectId, projects, linkedReimbursements = null, busy, run }: {
  invoiceId: string; workspaceId: string; projectId: string; projects: Array<{ id: string; name: string }>;
  linkedReimbursements?: LinkedReimbursements | null; busy: boolean; run: RunAction;
}) {
  const targets = projects.filter((project) => project.id !== projectId);
  const [target, setTarget] = useState(targets[0]?.id ?? "");
  const [refused, setRefused] = useState<LinkedReimbursements | null>(null);
  const linked = refused ?? (linkedReimbursements?.count ? linkedReimbursements : null);
  return <details>
    <summary>Changer de chantier</summary>
    <form className="ledger-bar" onSubmit={(event) => {
      event.preventDefault();
      const choice = new FormData(event.currentTarget).get("linkedReimbursements");
      run(async () => {
        try {
          await requestJson(`/api/accounting/invoices/${encodeURIComponent(invoiceId)}/project`, "PUT", {
            workspaceId, projectId: target || null, ...(choice ? { linkedReimbursements: String(choice) } : {}),
          });
        } catch (cause) {
          const asked = cause instanceof RequestError ? cause.body.linkedReimbursements as LinkedReimbursements | undefined : undefined;
          if (!asked) throw cause;
          setRefused(asked);
          return "Rien n’a été déplacé. Choisissez ce que deviennent les remboursements liés, puis confirmez à nouveau.";
        }
        return target ? "Facture déplacée avec ses paiements et leurs preuves." : "Facture détachée du chantier. Ses paiements restent en comptabilité.";
      });
    }}>
      <label>Nouveau chantier<select name="projectId" value={target} onChange={(event) => setTarget(event.target.value)}>
        {targets.map((project) => <option key={project.id} value={project.id}>{project.name}</option>)}
        <option value="">Aucun chantier (détacher)</option>
      </select></label>
      {linked && <fieldset className="invoice-payment-fields">
        <legend>{linked.count === 1 ? "1 remboursement au mandataire est lié" : `${linked.count} remboursements au mandataire sont liés`} à cette facture ({formatEuroCents(linked.totalCents)})</legend>
        {REIMBURSEMENT_CHOICES.filter((option) => target || option.value !== "move").map((option) => <label key={option.value} className="checkbox-label">
          <input type="radio" name="linkedReimbursements" value={option.value} required /> {option.label}
        </label>)}
      </fieldset>}
      <p>Les membres du nouveau chantier verront la facture et ses paiements. Ceux de l’ancien ne les verront plus. Détacher la facture efface la note et la mention « liquide » de ses mouvements.</p>
      <button disabled={busy}>Confirmer le changement</button>
    </form>
  </details>;
}

export const PAYERS = { owner: "le propriétaire", mandatary: "le mandataire", other: "un tiers" } as const;
export type InvoicePayment = { id: string; paidOn: string; amountCents: number; paidBy: keyof typeof PAYERS; readOnly?: boolean };

const PARTY_OPTIONS = [["owner", "Propriétaire"], ["mandatary", "Mandataire"], ["other", "Autre"]] as const;
type Party = InvoicePayment["paidBy"];

/**
 * Who paid, or who received money. No party is selected in advance: a wrong guess creates a debt that does not exist.
 * `empty` names the blank choice: an answer to pick (required) or a real answer such as "not paid yet" (optional).
 * With `value` and `onChange` the parent follows the choice; otherwise the form reads it on submit.
 */
export function PayerSelect({ label = "Payé par", name = "paidBy", current, empty = { label: "Choisir qui a payé", selectable: false }, value, onChange }: {
  label?: string; name?: string; current?: Party; empty?: { label: string; selectable: boolean };
  value?: Party | ""; onChange?: (party: Party | "") => void;
}) {
  const choice = onChange ? { value: value ?? "", onChange: (event: { target: { value: string } }) => onChange(event.target.value as Party | "") } : { defaultValue: current ?? "" };
  return <label>{label}<select name={name} {...choice} required={!empty.selectable}>
    {(!current || empty.selectable) && <option value="" disabled={!empty.selectable}>{empty.label}</option>}
    {PARTY_OPTIONS.map(([party, text]) => <option key={party} value={party}>{text}</option>)}
  </select></label>;
}

export function changePayer(invoiceId: string, workspaceId: string, paymentId: string, paidBy: InvoicePayment["paidBy"], run: RunAction) {
  run(async () => {
    await requestJson(`/api/accounting/invoices/${encodeURIComponent(invoiceId)}/payments`, "PATCH", { workspaceId, paymentId, paidBy });
    return `Paiement attribué : payé par ${PAYERS[paidBy]}. Le pot de débours est à jour.`;
  });
}

export function InvoicePayments({ invoiceId, workspaceId, payments, busy, run }: {
  invoiceId: string; workspaceId: string; payments: InvoicePayment[]; busy: boolean; run: RunAction;
}) {
  if (!payments.length) return null;
  return <ul>{payments.map((payment) => <li key={payment.id}>
    {formatEuroCents(payment.amountCents)} le {frenchDate(payment.paidOn)}, par {PAYERS[payment.paidBy]}{" "}
    {!payment.readOnly && <><button type="button" className="secondary-button" disabled={busy} aria-label={`Annuler le paiement de ${formatEuroCents(payment.amountCents)} du ${frenchDate(payment.paidOn)}`} onClick={() => {
      if (!window.confirm(`Annuler le paiement de ${formatEuroCents(payment.amountCents)} du ${frenchDate(payment.paidOn)} ? Son écriture comptable et son mouvement de chantier seront supprimés.`)) return;
      run(async () => {
        await requestJson(`/api/accounting/invoices/${encodeURIComponent(invoiceId)}/payments`, "DELETE", { workspaceId, paymentId: payment.id });
        return "Paiement annulé, avec son écriture et son mouvement de chantier.";
      });
    }}>Annuler ce paiement</button>
    <details>
      <summary>Changer le payeur</summary>
      <form className="ledger-bar" onSubmit={(event) => {
        event.preventDefault();
        changePayer(invoiceId, workspaceId, payment.id, String(new FormData(event.currentTarget).get("paidBy")) as InvoicePayment["paidBy"], run);
      }}>
        <PayerSelect key={payment.paidBy} label="Payé en réalité par" current={payment.paidBy} />
        <button disabled={busy}>Enregistrer le payeur</button>
      </form>
    </details></>}
  </li>)}</ul>;
}
