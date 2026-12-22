"use client";

import { useEffect, useRef, useState, type FormEvent } from "react";
import { parseEuroToCents } from "../../../../packages/domain/src/money.js";
import type { InvoiceSettlement as Settlement } from "../../../../packages/domain/src/invoice-settlement.js";
import type { DuplicateNotice } from "@/server/ledger/duplicates";
import { fileFingerprint, forgetAttempt, rememberAttempt } from "../attempt-key";
import type { Draft, DraftSlot } from "../draft-list";
import DuplicateWarning, { duplicateFrom, isDuplicateConfirmed } from "../duplicate-warning";
import { PayerSelect } from "../invoice-actions";
import { localToday } from "../ledger-format";
import { requestJson } from "../request-json";
import InvoiceAllocations, { type AllocationChoice, type Allocations } from "./invoice-allocations";
import { uploadToProject, type ProjectScope } from "./project-upload";

export const MOVEMENT_TYPES = [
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

/**
 * Records the movement a form describes, with its proof. Shared by the movement drafts and the reimbursement form of the pot.
 * Throws the message to show. The caller forgets the attempt once the page shows the movement.
 */
export async function recordMovement(form: HTMLFormElement, scope: ProjectScope, storageKey: string, confirmDuplicate: boolean) {
  const data = new FormData(form);
  const type = String(data.get("type"));
  const invoiceIds = data.getAll("allocationInvoiceId").map(String);
  if (!invoiceIds.length && (type === "supplier_payment" || type === "supplier_refund")) throw new Error("Cochez la ou les factures concernées.");
  let amount: { amountCents: number } | { allocations: Array<{ invoiceId: string; amountCents: number }> };
  try {
    const positive = (value: FormDataEntryValue | null) => { const cents = parseEuroToCents(String(value)); if (cents <= 0) throw new RangeError(); return cents; };
    amount = invoiceIds.length
      ? { allocations: invoiceIds.map((invoiceId) => ({ invoiceId, amountCents: positive(data.get(`allocationAmount:${invoiceId}`)) })) }
      : { amountCents: positive(data.get("amount")) };
  } catch { throw new Error("Saisissez des montants positifs, avec deux décimales au maximum."); }
  const file = data.get("proof");
  const proof = file instanceof File && file.size ? file : null;
  const paidInCash = data.get("paidInCash") === "on";
  if (paidInCash && proof && type !== "supplier_refund") throw new Error("Ne joignez pas une preuve de virement à un paiement liquide.");
  if (type === "supplier_refund" && !proof) throw new Error("Joignez un justificatif du remboursement réellement reçu.");
  const movementRequest = {
    type,
    occurredOn: String(data.get("occurredOn")),
    ...amount,
    ...(type === "supplier_refund" ? { receivedBy: String(data.get("receivedBy")) } : type === "supplier_payment" ? { paidBy: String(data.get("paidBy")) } : {}),
    paidInCash,
    note: String(data.get("note") ?? ""),
  };
  const fingerprint = JSON.stringify({ projectId: scope.projectId, ...movementRequest, proof: proof && fileFingerprint(proof) });
  const { attempt, save } = rememberAttempt(storageKey, fingerprint, () => ({ key: crypto.randomUUID(), evidenceDocumentId: null as string | null }));
  if (proof && !attempt.evidenceDocumentId) {
    attempt.evidenceDocumentId = await uploadToProject(proof, scope);
    save();
  }
  await requestJson(`/api/projects/${encodeURIComponent(scope.projectId)}/debours`, "POST", {
    ...movementRequest,
    evidenceDocumentId: attempt.evidenceDocumentId,
    idempotencyKey: attempt.key,
    confirmDuplicate,
  });
}

/** One movement to add to the project. A draft picked from a proof file starts with that proof attached. */
export default function MovementDraftForm({ draft: { id, seed: proof }, scope, choices, slot }: {
  draft: Draft<File | null>; scope: ProjectScope; choices: (type: string) => AllocationChoice[]; slot: DraftSlot;
}) {
  const [type, setType] = useState("advance");
  const [allocations, setAllocations] = useState<Allocations>({});
  const [date, setDate] = useState(localToday);
  // The date follows the first checked invoice until the person types one.
  const [dateEdited, setDateEdited] = useState(false);
  const [duplicate, setDuplicate] = useState<DuplicateNotice | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const proofInput = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (!proof || !proofInput.current) return;
    const files = new DataTransfer();
    files.items.add(proof);
    proofInput.current.files = files.files;
  }, [proof]);
  const allocationRule = INVOICE_ALLOCATIONS[type];
  const hasInvoices = Object.keys(allocations).length > 0;

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const storageKey = `compta:project-movement:${scope.projectId}:${id}`;
    setSaving(true); setError(""); setDuplicate(null);
    try {
      await recordMovement(event.currentTarget, scope, storageKey, isDuplicateConfirmed(event));
      await slot.saved({ kind: "success", text: MOVEMENT_SAVED });
      forgetAttempt(storageKey);
    } catch (cause) {
      const found = duplicateFrom(cause);
      if (found) setDuplicate(found);
      else setError(cause instanceof Error ? cause.message : "Enregistrement impossible.");
    }
    finally { setSaving(false); }
  }

  return <form className="ledger-bar" {...slot.bind(save)} onChange={() => setDuplicate(null)}>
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
    <label>{type === "supplier_refund" ? "Justificatif du remboursement reçu" : type === "supplier_payment" ? "Preuve de virement ou justificatif (inutile si la facture est acquittée)" : "Preuve de virement ou justificatif"}<input ref={proofInput} name="proof" type="file" accept="application/pdf,image/jpeg,image/png,image/webp" required={type === "supplier_refund"} /></label>
    <label className="checkbox-label"><input name="paidInCash" type="checkbox" /> {type === "supplier_refund" ? "Remboursement reçu en espèces" : "Paiement en liquide"}</label>
    <label>Note<input name="note" maxLength={1000} /></label>
    <button disabled={saving}>{saving ? "Enregistrement…" : "Ajouter le mouvement"}</button>
    {error && <p role="alert" className="ledger-error">{error}</p>}
    {duplicate && <DuplicateWarning workspaceId={scope.workspaceId} duplicate={duplicate} busy={saving} onDismiss={() => setDuplicate(null)} />}
  </form>;
}
