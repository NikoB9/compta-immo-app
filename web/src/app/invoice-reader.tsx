"use client";

import { useEffect, useRef, useState, type ChangeEvent } from "react";
import { extractInvoiceLocally, extractInvoiceWithLiteLLM, invoiceOcrNeedsSecondPass, type InvoiceOcrResult } from "./chantiers/invoice-ocr";
import { lineAmounts, LinesTotalCheck } from "./invoice-lines";
import { centsInput, requestJson } from "./request-json";

type ReaderFields = { supplierName: string; invoiceNumber: string; invoiceDate: string; total: string };
const EMPTY_FIELDS: ReaderFields = { supplierName: "", invoiceNumber: "", invoiceDate: "", total: "" };

function fieldsFrom(result: InvoiceOcrResult): ReaderFields {
  return { supplierName: result.supplierName, invoiceNumber: result.invoiceNumber, invoiceDate: result.invoiceDate, total: centsInput(result.totalCents) };
}

/** Replaces only the values that nobody edited since the previous proposal. */
function merge(current: ReaderFields, previous: ReaderFields, next: ReaderFields): ReaderFields {
  const pick = (name: keyof ReaderFields) => !current[name] || current[name] === previous[name] ? next[name] || current[name] : current[name];
  return { supplierName: pick("supplierName"), invoiceNumber: pick("invoiceNumber"), invoiceDate: pick("invoiceDate"), total: pick("total") };
}

export type AiState = { available: boolean; mode: "manual" | "automatic" };
const AI_OFF: AiState = { available: false, mode: "manual" };

/** Whether the administrator configured the agent. An unreachable answer counts as "not available". */
export function useAiReader(workspaceId: string) {
  const [state, setState] = useState<AiState>(AI_OFF);
  useEffect(() => {
    if (!workspaceId) return;
    const controller = new AbortController();
    requestJson<AiState>(`/api/ocr/litellm?workspaceId=${encodeURIComponent(workspaceId)}`, "GET", undefined, controller.signal)
      .then(setState).catch(() => { if (!controller.signal.aborted) setState(AI_OFF); });
    return () => controller.abort();
  }, [workspaceId]);
  return state;
}

/** Reads an invoice file and proposes the form fields. Shared by the accounting and project pages. `ai` comes from `useAiReader`, asked once per page. */
export function useInvoiceReader(workspaceId: string, ai: AiState) {
  const [fields, setFields] = useState(EMPTY_FIELDS);
  const [ocr, setOcr] = useState<InvoiceOcrResult | null>(null);
  const [file, setFile] = useState<File | null>(null);
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState("");
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  // A slow reading of a replaced file must not overwrite the current one.
  const reading = useRef(0);
  // The local reading takes seconds. The automatic mode looks at the settings known when it ends.
  const latestAi = useRef(ai);
  useEffect(() => { latestAi.current = ai; }, [ai]);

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
    let local: InvoiceOcrResult | null = null;
    await run(id, "Préparation de l’OCR local…", async () => {
      const result = await extractInvoiceLocally(next, (text) => { if (reading.current === id) setProgress(text); });
      if (reading.current !== id) return;
      local = result;
      setOcr(result);
      setFields((current) => merge(current, EMPTY_FIELDS, fieldsFrom(result)));
      setMessage(`Lecture faite sur cet appareil. ${result.lines.length} ligne(s) détectée(s). Contrôlez les champs avant d’enregistrer.`);
    }, "La lecture locale a échoué.");
    if (latestAi.current.available && latestAi.current.mode === "automatic" && reading.current === id && (!local || invoiceOcrNeedsSecondPass(local))) await readWithAi(next, local);
  }

  async function readWithAi(source = file, basis = ocr) {
    if (!source) return;
    const id = reading.current;
    const previous = basis ? fieldsFrom(basis) : EMPTY_FIELDS;
    await run(id, "Envoi des pages à l’agent IA…", async () => {
      const result = await extractInvoiceWithLiteLLM(source, workspaceId);
      if (reading.current !== id) return;
      setOcr(result);
      setFields((current) => merge(current, previous, fieldsFrom(result)));
      setMessage(`Propositions de l’agent IA reçues. ${result.lines.length} ligne(s) à vérifier dans le document original.`);
    }, "L’analyse par l’agent IA a échoué.");
  }

  return {
    ai, fields, ocr, file, busy, progress, message, error, read, readWithAi, reset,
    setField: (name: keyof ReaderFields, value: string) => setFields((current) => ({ ...current, [name]: value })),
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

type StoredInvoice = { id: string; documentId: string; supplierName: string; invoiceNumber: string | null; invoiceDate: string | null; totalCents: number };

/**
 * Opens the stored file of an invoice, reads it again on this device or with the agent, then stores its lines unless `store` is false.
 * With `keepReviewedLines`, the server leaves the invoice alone once a person confirmed, excluded or edited one of its lines.
 */
export async function readStoredInvoice(invoice: StoredInvoice, workspaceId: string, { withAi, store = true, keepReviewedLines = false, onProgress = () => undefined }: {
  withAi: boolean; store?: boolean; keepReviewedLines?: boolean; onProgress?: (text: string) => void;
}) {
  onProgress("Ouverture du document…");
  const response = await fetch(`/api/documents/${encodeURIComponent(invoice.documentId)}`, { cache: "no-store" });
  if (!response.ok) throw new Error("Le document d’origine est indisponible.");
  const blob = await response.blob();
  const file = new File([blob], "facture", { type: blob.type });
  if (withAi) onProgress("Lecture par l’agent IA…");
  const result = withAi ? await extractInvoiceWithLiteLLM(file, workspaceId) : await extractInvoiceLocally(file, onProgress);
  if (store) {
    await requestJson(`/api/accounting/invoices/${encodeURIComponent(invoice.id)}/ocr`, "POST", {
      workspaceId, ...(keepReviewedLines ? { keepReviewedLines: true } : {}),
      ...ocrPayload(result, { supplierName: invoice.supplierName, invoiceNumber: invoice.invoiceNumber ?? "", invoiceDate: invoice.invoiceDate ?? "", totalCents: invoice.totalCents }),
    });
  }
  return result;
}

export type InvoiceReader = ReturnType<typeof useInvoiceReader>;

/** The fields the reader fills. Each page names the total its own way. */
export function InvoiceReaderFields({ reader, totalLabel }: { reader: InvoiceReader; totalLabel: string }) {
  const field = (name: keyof ReaderFields) => ({
    name, value: reader.fields[name], onChange: (event: ChangeEvent<HTMLInputElement>) => reader.setField(name, event.target.value),
  });
  return <>
    <label>Fournisseur<input {...field("supplierName")} required maxLength={300} /></label>
    <label>Numéro de facture<input {...field("invoiceNumber")} maxLength={120} /></label>
    <label>Date de facture<input {...field("invoiceDate")} type="date" /></label>
    <label>{totalLabel}<input {...field("total")} inputMode="decimal" required maxLength={32} /></label>
  </>;
}

export function InvoiceReaderStatus({ reader }: { reader: InvoiceReader }) {
  const { ocr } = reader;
  return <>
    {reader.error && <p role="alert" className="ledger-error">{reader.error}</p>}
    {reader.progress ? <p role="status">{reader.progress}</p> : reader.message && <p role="status">{reader.message}</p>}
    {ocr && ocr.engine !== "litellm" && invoiceOcrNeedsSecondPass(ocr) && <p>{reader.ai.available
      ? "La lecture locale semble incomplète. L’agent IA peut relire les pages. Elles seront envoyées au fournisseur choisi dans l’administration."
      : <>La lecture locale semble incomplète. Complétez les champs à la main, ou <a href="/administration#ai-title">configurez l’agent IA</a>.</>}</p>}
    {reader.file && reader.ai.available && !reader.busy && <button type="button" className="secondary-button" onClick={() => void reader.readWithAi()}>Relire avec l’agent IA</button>}
    {ocr && ocr.lines.length > 0 && <details>
      <summary>{ocr.lines.length} ligne(s) détectée(s) à contrôler</summary>
      <ul>{ocr.lines.slice(0, 40).map((line, index) => <li key={`${line.sourcePage}-${index}`}>Page {line.sourcePage} · {line.description} · {lineAmounts(line)}</li>)}</ul>
      <LinesTotalCheck lines={ocr.lines} totalCents={ocr.totalCents} />
    </details>}
  </>;
}
