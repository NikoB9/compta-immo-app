"use client";

import { useEffect, useEffectEvent, useRef, useState, type FormEvent } from "react";
import { parseEuroToCents } from "../../../../packages/domain/src/money.js";
import type { DuplicateNotice } from "@/server/ledger/duplicates";
import { fileFingerprint, forgetAttempt, rememberAttempt } from "../attempt-key";
import type { Draft, DraftSlot } from "../draft-list";
import DuplicateWarning, { duplicateFrom, isDuplicateConfirmed } from "../duplicate-warning";
import { PayerSelect, type InvoicePayment } from "../invoice-actions";
import { InvoiceReaderStatus, ocrPayload, useInvoiceReader } from "../invoice-reader";
import { localToday } from "../ledger-format";
import { requestJson } from "../request-json";
import { uploadToProject, type ProjectScope } from "./project-upload";

/** The payment recorded with a new invoice has its own key, so a retry finds it instead of paying twice. */
type InvoiceAttempt = { key: string; documentId: string | null; paymentKey: string; proofDocumentId: string | null };

async function fileSha256(file: File) {
  // Absent outside HTTPS. The server compares the file again after the upload.
  if (!crypto.subtle) return null;
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", await file.arrayBuffer()));
  return Array.from(digest, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

/** One invoice file to add to the project, read as soon as it is picked, with its payment when it is already paid. */
export default function InvoiceDraftForm({ draft: { id, seed: file }, scope, slot }: { draft: Draft<File>; scope: ProjectScope; slot: DraftSlot }) {
  const { workspaceId, projectId } = scope;
  const reader = useInvoiceReader(workspaceId);
  const [payer, setPayer] = useState<InvoicePayment["paidBy"] | "">("");
  // Null while the payment date follows the invoice date.
  const [paymentDate, setPaymentDate] = useState<string | null>(null);
  const [duplicate, setDuplicate] = useState<DuplicateNotice | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const read = useEffectEvent(() => void reader.read(file));
  // The ref keeps the development double mount from reading the file twice.
  const started = useRef(false);
  useEffect(() => { if (!started.current) { started.current = true; read(); } }, []);

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    const confirmDuplicate = isDuplicateConfirmed(event);
    if (reader.busy) { setError("Attendez la fin de la lecture OCR."); return; }
    let totalCents: number;
    try { totalCents = parseEuroToCents(String(data.get("total"))); if (totalCents <= 0) throw new RangeError(); }
    catch { setError("Saisissez le montant positif de la facture, avec deux décimales au maximum."); return; }
    const proof = data.get("paymentProof");
    const proofFile = payer && proof instanceof File && proof.size ? proof : null;
    const paidInCash = Boolean(payer) && data.get("paymentInCash") === "on";
    if (paidInCash && proofFile) { setError("Ne joignez pas une preuve de virement à un paiement liquide."); return; }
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
    const { attempt, save: saveAttempt } = rememberAttempt<InvoiceAttempt>(storageKey, JSON.stringify(invoiceInput),
      () => ({ key: crypto.randomUUID(), documentId: null, paymentKey: crypto.randomUUID(), proofDocumentId: null }));
    setSaving(true); setError(""); setDuplicate(null);
    try {
      if (!attempt.documentId && !confirmDuplicate) {
        const { duplicate: found } = await requestJson<{ duplicate: DuplicateNotice | null }>("/api/accounting/invoices/duplicates", "POST", {
          workspaceId, supplierName: invoiceInput.supplierName, invoiceNumber: invoiceInput.invoiceNumber, totalCents, sha256: await fileSha256(file),
        });
        if (found) { setDuplicate(found); return; }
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
      let paymentError = "";
      if (invoiceInput.payment) {
        try {
          if (proofFile && !attempt.proofDocumentId) {
            attempt.proofDocumentId = await uploadToProject(proofFile, scope);
            saveAttempt();
          }
          await requestJson(`/api/projects/${encodeURIComponent(projectId)}/debours`, "POST", {
            type: "supplier_payment",
            occurredOn: invoiceInput.payment.paidOn,
            allocations: [{ invoiceId: invoice.id, amountCents: totalCents }],
            paidBy: payer,
            paidInCash,
            note: "",
            evidenceDocumentId: attempt.proofDocumentId,
            idempotencyKey: attempt.paymentKey,
          });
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
    } catch (cause) {
      const found = duplicateFrom(cause);
      if (found) setDuplicate(found);
      else setError(cause instanceof Error ? cause.message : "Enregistrement de la facture impossible.");
    }
    finally { setSaving(false); }
  }

  return <>
    <form className="ledger-bar" {...slot.bind(save)} onChange={() => setDuplicate(null)}>
      <label>Fournisseur<input name="supplier" value={reader.fields.supplierName} onChange={(event) => reader.setField("supplierName", event.target.value)} required maxLength={300} /></label>
      <label>Numéro de facture<input name="invoiceNumber" value={reader.fields.invoiceNumber} onChange={(event) => reader.setField("invoiceNumber", event.target.value)} maxLength={120} /></label>
      <label>Date de facture<input name="invoiceDate" type="date" value={reader.fields.invoiceDate} onChange={(event) => reader.setField("invoiceDate", event.target.value)} /></label>
      <label>Total de la facture<input name="total" inputMode="decimal" value={reader.fields.total} onChange={(event) => reader.setField("total", event.target.value)} required /></label>
      <fieldset className="invoice-payment-fields">
        <legend>Paiement</legend>
        <PayerSelect label="Payée par" name="invoicePaidBy" empty={{ label: "Pas encore payée", selectable: true }} value={payer} onChange={setPayer} />
        {payer && <>
          <label>Date du paiement<input name="paymentDate" type="date" value={paymentDate ?? (reader.fields.invoiceDate || localToday())} onChange={(event) => setPaymentDate(event.target.value)} required /></label>
          <label className="checkbox-label"><input name="paymentInCash" type="checkbox" /> Paiement en liquide</label>
          <label>Preuve de virement (facultative)<input name="paymentProof" type="file" accept="application/pdf,image/jpeg,image/png,image/webp" /></label>
        </>}
        <label className="checkbox-label"><input name="receipted" type="checkbox" /> Facture acquittée (vaut preuve de paiement)</label>
        <p>Le paiement couvre le total de la facture. Pour un paiement partiel, laissez « Pas encore payée » et utilisez « Ajouter un mouvement ».</p>
      </fieldset>
      <button disabled={saving || reader.busy}>{saving ? "Enregistrement…" : reader.busy ? "Lecture OCR en cours…" : "Enregistrer la facture"}</button>
      {error && <p role="alert" className="ledger-error">{error}</p>}
      {duplicate && <DuplicateWarning workspaceId={workspaceId} duplicate={duplicate} busy={saving} onDismiss={() => setDuplicate(null)} />}
    </form>
    <InvoiceReaderStatus reader={reader} />
  </>;
}
