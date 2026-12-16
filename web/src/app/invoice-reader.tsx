"use client";

import { useRef, useState } from "react";
import { formatEuroCents } from "../../../packages/domain/src/money.js";
import { extractInvoiceLocally, extractInvoiceWithLiteLLM, invoiceOcrNeedsSecondPass, type InvoiceOcrResult } from "./chantiers/invoice-ocr";
import { centsInput } from "./request-json";

export type InvoiceReaderFields = { supplierName: string; invoiceNumber: string; invoiceDate: string; total: string };
const EMPTY_FIELDS: InvoiceReaderFields = { supplierName: "", invoiceNumber: "", invoiceDate: "", total: "" };

function fieldsFrom(result: InvoiceOcrResult): InvoiceReaderFields {
  return { supplierName: result.supplierName, invoiceNumber: result.invoiceNumber, invoiceDate: result.invoiceDate, total: centsInput(result.totalCents) };
}

/** Replaces only the values that nobody edited since the previous proposal. */
function merge(current: InvoiceReaderFields, previous: InvoiceReaderFields, next: InvoiceReaderFields): InvoiceReaderFields {
  const pick = (name: keyof InvoiceReaderFields) => !current[name] || current[name] === previous[name] ? next[name] || current[name] : current[name];
  return { supplierName: pick("supplierName"), invoiceNumber: pick("invoiceNumber"), invoiceDate: pick("invoiceDate"), total: pick("total") };
}

/** Reads an invoice file and proposes the form fields. Shared by the accounting and project pages. */
export function useInvoiceReader(workspaceId: string) {
  const [fields, setFields] = useState(EMPTY_FIELDS);
  const [ocr, setOcr] = useState<InvoiceOcrResult | null>(null);
  const [file, setFile] = useState<File | null>(null);
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState("");
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  // A slow reading of a replaced file must not overwrite the current one.
  const reading = useRef(0);

  async function run(id: number, start: string, task: () => Promise<void>, failure: string) {
    setBusy(true); setProgress(start); setError(""); setMessage("");
    try { await task(); }
    catch (cause) { if (reading.current === id) setError(cause instanceof Error ? cause.message : failure); }
    finally { if (reading.current === id) { setBusy(false); setProgress(""); } }
  }

  function reset() {
    reading.current += 1;
    setFields(EMPTY_FIELDS); setOcr(null); setFile(null); setBusy(false); setProgress(""); setMessage(""); setError("");
  }

  async function read(next: File | null) {
    reset();
    setFile(next);
    if (!next) return;
    const id = reading.current;
    await run(id, "Préparation de l’OCR local…", async () => {
      const result = await extractInvoiceLocally(next, (text) => { if (reading.current === id) setProgress(text); });
      if (reading.current !== id) return;
      setOcr(result);
      setFields((current) => merge(current, EMPTY_FIELDS, fieldsFrom(result)));
      setMessage(`Lecture faite sur cet appareil. ${result.lines.length} ligne(s) détectée(s). Contrôlez les champs avant d’enregistrer.`);
    }, "La lecture locale a échoué.");
  }

  async function readWithAi() {
    if (!file || !workspaceId) return;
    const id = reading.current;
    const previous = ocr ? fieldsFrom(ocr) : EMPTY_FIELDS;
    await run(id, "Envoi des pages à l’agent IA…", async () => {
      const result = await extractInvoiceWithLiteLLM(file, workspaceId);
      if (reading.current !== id) return;
      setOcr(result);
      setFields((current) => merge(current, previous, fieldsFrom(result)));
      setMessage(`Propositions de l’agent IA reçues. ${result.lines.length} ligne(s) à vérifier dans le document original.`);
    }, "L’analyse par l’agent IA a échoué.");
  }

  return {
    fields, ocr, file, busy, progress, message, error, read, readWithAi, reset,
    setField: (name: keyof InvoiceReaderFields, value: string) => setFields((current) => ({ ...current, [name]: value })),
  };
}

/** Body shared by both endpoints that store a reading. */
export function ocrPayload(ocr: InvoiceOcrResult, reviewed: { supplierName: string; invoiceNumber: string; invoiceDate: string; totalCents: number }) {
  return {
    engine: ocr.engine,
    engineVersion: ocr.engineVersion,
    recognizedText: ocr.recognizedText,
    pageCount: ocr.pages.length,
    lines: ocr.lines.slice(0, 200),
    extractedFields: { supplierName: ocr.supplierName, invoiceNumber: ocr.invoiceNumber, invoiceDate: ocr.invoiceDate, totalCents: ocr.totalCents },
    reviewedFields: {
      supplierName: reviewed.supplierName, invoiceNumber: reviewed.invoiceNumber || null,
      invoiceDate: reviewed.invoiceDate || null, totalCents: reviewed.totalCents,
    },
  };
}

export function InvoiceReaderStatus({ reader }: { reader: ReturnType<typeof useInvoiceReader> }) {
  const { ocr } = reader;
  return <>
    {reader.error && <p role="alert" className="ledger-error">{reader.error}</p>}
    {reader.progress ? <p role="status">{reader.progress}</p> : reader.message && <p role="status">{reader.message}</p>}
    {ocr && invoiceOcrNeedsSecondPass(ocr) && <>
      <p>La lecture locale semble incomplète. Vous pouvez envoyer les pages en images à l’agent IA configuré par l’administrateur. Aucun envoi n’a lieu sans votre action.</p>
      <button type="button" className="secondary-button" disabled={reader.busy} onClick={() => void reader.readWithAi()}>Envoyer les pages à l’agent IA</button>
    </>}
    {ocr && ocr.lines.length > 0 && <details>
      <summary>{ocr.lines.length} ligne(s) détectée(s) à contrôler</summary>
      <ul>{ocr.lines.slice(0, 40).map((line, index) => <li key={`${line.sourcePage}-${index}`}>Page {line.sourcePage} · {line.description} · {formatEuroCents(line.lineTotalCents)}</li>)}</ul>
    </details>}
  </>;
}
