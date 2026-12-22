"use client";

import { useEffect, useEffectEvent, useRef, useState } from "react";
import { parseEuroToCents } from "../../../../packages/domain/src/money.js";
import type { DuplicateNotice } from "@/server/ledger/duplicates";
import { fileFingerprint, forgetAttempt, rememberAttempt } from "../attempt-key";
import { useDraftSubmit, type Draft, type DraftSlot } from "../draft-list";
import { PayerSelect, type InvoicePayment } from "../invoice-actions";
import { InvoiceReaderFields, InvoiceReaderStatus, ocrPayload, useInvoiceReader, type AiState } from "../invoice-reader";
import { localToday } from "../ledger-format";
import { DOCUMENT_TYPES, requestJson } from "../request-json";
import { CASH_PROOF_ERROR, postMovement, uploadToProject, type ProjectScope } from "./project-movement";

async function fileSha256(file: File) {
  // Absent outside HTTPS. The server compares the file again after the upload.
  if (!crypto.subtle) return null;
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", await file.arrayBuffer()));
  return Array.from(digest, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

/** One invoice file to add to the project, read as soon as it is picked, with its payment when it is already paid. */
export default function InvoiceDraftForm({ draft: { id, seed: file }, scope, ai, slot }: { draft: Draft<File>; scope: ProjectScope; ai: AiState; slot: DraftSlot }) {
  const { workspaceId, projectId } = scope;
  const reader = useInvoiceReader(workspaceId, ai);
  const [payer, setPayer] = useState<InvoicePayment["paidBy"] | "">("");
  // Null while the payment date follows the invoice date.
  const [paymentDate, setPaymentDate] = useState<string | null>(null);
  const read = useEffectEvent(() => void reader.read(file));
  // The ref keeps the development double mount from reading the file twice.
  const started = useRef(false);
  useEffect(() => { if (!started.current) { started.current = true; read(); } }, []);

  const { saving, form, feedback } = useDraftSubmit(slot, workspaceId, "Enregistrement de la facture impossible.", async (element, confirmDuplicate): Promise<DuplicateNotice | void> => {
    const data = new FormData(element);
    if (reader.busy) throw new Error("Attendez la fin de la lecture OCR.");
    let totalCents: number;
    try { totalCents = parseEuroToCents(String(data.get("total"))); if (totalCents <= 0) throw new RangeError(); }
    catch { throw new Error("Saisissez le montant positif de la facture, avec deux décimales au maximum."); }
    const proof = data.get("paymentProof");
    const proofFile = payer && proof instanceof File && proof.size ? proof : null;
    const paidInCash = Boolean(payer) && data.get("paymentInCash") === "on";
    if (paidInCash && proofFile) throw new Error(CASH_PROOF_ERROR);
    const invoiceInput = {
      projectId,
      supplierName: reader.fields.supplierName.trim(),
      invoiceNumber: reader.fields.invoiceNumber.trim(),
      invoiceDate: reader.fields.invoiceDate,
      totalCents,
      receipted: data.get("receipted") === "on",
      file: fileFingerprint(file),
      payment: payer ? { paidBy: payer, paidOn: String(data.get("paymentDate")), paidInCash, proof: proofFile && fileFingerprint(proofFile) } : null,
    };
    const storageKey = `compta:project-invoice:${projectId}:${id}`;
    const { attempt, save: saveAttempt } = rememberAttempt(storageKey, JSON.stringify(invoiceInput),
      () => ({ key: crypto.randomUUID(), documentId: null as string | null }));
    if (!attempt.documentId && !confirmDuplicate) {
      const { duplicate } = await requestJson<{ duplicate: DuplicateNotice | null }>("/api/accounting/invoices/duplicates", "POST", {
        workspaceId, supplierName: invoiceInput.supplierName, invoiceNumber: invoiceInput.invoiceNumber, totalCents, sha256: await fileSha256(file),
      });
      if (duplicate) return duplicate;
    }
    if (!attempt.documentId) {
      attempt.documentId = await uploadToProject(file, scope);
      saveAttempt();
    }
    const invoice = await requestJson<{ id: string }>(`/api/projects/${encodeURIComponent(projectId)}/invoices`, "POST", {
      supplierName: invoiceInput.supplierName,
      invoiceNumber: invoiceInput.invoiceNumber,
      invoiceDate: invoiceInput.invoiceDate,
      totalCents,
      receipted: invoiceInput.receipted,
      documentId: attempt.documentId,
      idempotencyKey: attempt.key,
      confirmDuplicate,
    });
    if (reader.ocr) {
      await requestJson(`/api/accounting/invoices/${encodeURIComponent(invoice.id)}/ocr`, "POST", { workspaceId, ...ocrPayload(reader.ocr, invoiceInput) });
    }
    // The invoice exists from here on. A failed payment must not send it again.
    const paymentKey = `${storageKey}:payment`;
    let paymentError = "";
    if (invoiceInput.payment) {
      try {
        await postMovement({
          type: "supplier_payment",
          occurredOn: invoiceInput.payment.paidOn,
          allocations: [{ invoiceId: invoice.id, amountCents: totalCents }],
          paidBy: invoiceInput.payment.paidBy,
          paidInCash,
          note: "",
        }, proofFile, scope, paymentKey, false);
      } catch (cause) {
        paymentError = cause instanceof Error ? cause.message : "Le paiement n’a pas abouti.";
      }
    }
    await slot.saved(paymentError
      ? { kind: "error", text: `Facture enregistrée, mais pas son paiement : ${paymentError} Ajoutez le paiement dans « Ajouter un mouvement ».` }
      : { kind: "success", text: invoiceInput.payment
        ? "Facture et paiement enregistrés. Vérifiez les informations de la facture et ses lignes avant de les confirmer."
        : "Facture enregistrée. Vérifiez ses informations et ses lignes avant de les confirmer." });
    forgetAttempt(storageKey);
    forgetAttempt(paymentKey);
  });

  return <>
    <form className="ledger-bar" {...form}>
      <InvoiceReaderFields reader={reader} totalLabel="Total de la facture" />
      <fieldset className="invoice-payment-fields">
        <legend>Paiement</legend>
        <PayerSelect label="Payée par" name="invoicePaidBy" empty={{ label: "Pas encore payée", selectable: true }} value={payer} onChange={setPayer} />
        {payer && <>
          <label>Date du paiement<input name="paymentDate" type="date" value={paymentDate ?? (reader.fields.invoiceDate || localToday())} onChange={(event) => setPaymentDate(event.target.value)} required /></label>
          <label className="checkbox-label"><input name="paymentInCash" type="checkbox" /> Paiement en liquide</label>
          <label>Preuve de virement (facultative)<input name="paymentProof" type="file" accept={DOCUMENT_TYPES} /></label>
        </>}
        <label className="checkbox-label"><input name="receipted" type="checkbox" /> Facture acquittée (vaut preuve de paiement)</label>
        <p>Le paiement couvre le total de la facture. Pour un paiement partiel, laissez « Pas encore payée » et utilisez « Ajouter un mouvement ».</p>
      </fieldset>
      <button disabled={saving || reader.busy}>{saving ? "Enregistrement…" : reader.busy ? "Lecture OCR en cours…" : "Enregistrer la facture"}</button>
      {feedback}
    </form>
    <InvoiceReaderStatus reader={reader} />
  </>;
}
