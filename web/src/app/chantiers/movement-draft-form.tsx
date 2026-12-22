"use client";

import { useEffect, useRef, useState } from "react";
import type { InvoiceSettlement as Settlement } from "../../../../packages/domain/src/invoice-settlement.js";
import { forgetAttempt } from "../attempt-key";
import { useDraftSubmit, type Draft, type DraftSlot } from "../draft-list";
import { PayerSelect } from "../invoice-actions";
import { localToday } from "../ledger-format";
import { DOCUMENT_TYPES } from "../request-json";
import InvoiceAllocations, { type AllocationChoice, type Allocations } from "./invoice-allocations";
import { parseMovementForm, postMovement, type ProjectScope } from "./project-movement";

const MOVEMENT_TYPES = [
  { value: "advance", label: "Avance vers le mandataire", effect: "Le propriétaire confie de l’argent au mandataire avant un achat." },
  { value: "supplier_payment", label: "Paiement fournisseur", effect: "Une facture est payée. Si le mandataire a payé, la dépense utilise le mandat et doit lui être remboursée. Si le propriétaire a payé, le pot ne bouge pas. Le paiement est ajouté au registre annuel à la date indiquée." },
  { value: "reimbursement", label: "Remboursement au mandataire", effect: "Le propriétaire rend au mandataire ce qu’il a avancé. Cochez les factures concernées pour relier le remboursement à leurs paiements." },
  { value: "supplier_refund", label: "Remboursement fournisseur", effect: "N’enregistrez ce mouvement que lorsque l’argent a réellement été reçu. Un avoir imputé sur une facture future n’est pas un encaissement et reste à rapprocher séparément. Le remboursement reçu est plafonné aux paiements enregistrés et ajouté au registre à vérifier, sans qualification fiscale automatique." },
  { value: "return", label: "Restitution au propriétaire", effect: "Le mandataire rend une avance qu’il n’a pas dépensée." },
];

export function movementLabel(type: string) {
  return MOVEMENT_TYPES.find((item) => item.value === type)?.label ?? type;
}

/** The movements that cover invoices, which invoices they can cover and the amount proposed for each. */
export const INVOICE_ALLOCATIONS: Partial<Record<string, { legend: string; suggestion: string; cents: (settlement: Settlement) => number; anyInvoice?: true }>> = {
  supplier_payment: { legend: "Factures payées", suggestion: "reste", cents: (settlement) => settlement.remainingCents },
  supplier_refund: { legend: "Factures remboursées par le fournisseur", suggestion: "payé", cents: (settlement) => settlement.netPaidCents, anyInvoice: true },
  reimbursement: { legend: "Factures remboursées au mandataire (facultatif)", suggestion: "à rembourser", cents: (settlement) => settlement.toReimburseCents },
};

export const MOVEMENT_SAVED = "Mouvement enregistré. La situation du pot est à jour.";

/** One movement to add to the project. A draft picked from a proof file starts with that proof attached. */
export default function MovementDraftForm({ draft: { id, seed: proof }, scope, choices, slot }: {
  draft: Draft<File | null>; scope: ProjectScope; choices: (type: string) => AllocationChoice[]; slot: DraftSlot;
}) {
  const [type, setType] = useState("advance");
  const [allocations, setAllocations] = useState<Allocations>({});
  const [date, setDate] = useState(localToday);
  // The date follows the first checked invoice until the person types one.
  const [dateEdited, setDateEdited] = useState(false);
  const proofInput = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (!proof || !proofInput.current) return;
    const files = new DataTransfer();
    files.items.add(proof);
    proofInput.current.files = files.files;
  }, [proof]);
  const allocationRule = INVOICE_ALLOCATIONS[type];
  const hasInvoices = Object.keys(allocations).length > 0;

  const { saving, form, feedback } = useDraftSubmit(slot, scope.workspaceId, "Enregistrement impossible.", async (element, confirmDuplicate) => {
    const { request, proof: attached } = parseMovementForm(element);
    // A draft without a file gets a new id after a reload: its attempt is found by what it records instead.
    const storageKey = `compta:project-movement:${scope.projectId}:${proof ? id : JSON.stringify(request)}`;
    await postMovement(request, attached, scope, storageKey, confirmDuplicate);
    await slot.saved({ kind: "success", text: MOVEMENT_SAVED });
    forgetAttempt(storageKey);
  });

  return <form className="ledger-bar" {...form}>
    <label>Type<select name="type" value={type} onChange={(event) => { setType(event.target.value); setAllocations({}); }}>
      {MOVEMENT_TYPES.map((item) => <option key={item.value} value={item.value}>{item.label}</option>)}
    </select></label>
    <label>Date<input name="occurredOn" type="date" value={date} onChange={(event) => { setDate(event.target.value); setDateEdited(true); }} required /></label>
    {/* With invoices checked, the amount is the sum of their amounts. */}
    {(!allocationRule || (type === "reimbursement" && !hasInvoices)) && <label>Montant<input name="amount" inputMode="decimal" required /></label>}
    {allocationRule && <InvoiceAllocations legend={allocationRule.legend} suggestion={allocationRule.suggestion}
      choices={choices(type)} value={allocations}
      onChange={(next, toggled, checked) => {
        setAllocations(next);
        // A payment is usually made the day of the invoice.
        if (checked && type === "supplier_payment" && !dateEdited && Object.keys(next).length === 1 && toggled.invoiceDate) setDate(toggled.invoiceDate);
      }} />}
    <p>{MOVEMENT_TYPES.find((item) => item.value === type)?.effect}</p>
    {type === "supplier_refund" ? <PayerSelect label="Remboursement reçu par" name="receivedBy" current="mandatary" /> : type === "supplier_payment" && <PayerSelect />}
    <label>{type === "supplier_refund" ? "Justificatif du remboursement reçu" : type === "supplier_payment" ? "Preuve de virement ou justificatif (inutile si la facture est acquittée)" : "Preuve de virement ou justificatif"}<input ref={proofInput} name="proof" type="file" accept={DOCUMENT_TYPES} required={type === "supplier_refund"} /></label>
    <label className="checkbox-label"><input name="paidInCash" type="checkbox" /> {type === "supplier_refund" ? "Remboursement reçu en espèces" : "Paiement en liquide"}</label>
    <label>Note<input name="note" maxLength={1000} /></label>
    <button disabled={saving}>{saving ? "Enregistrement…" : "Ajouter le mouvement"}</button>
    {feedback}
  </form>;
}
