import type { PDFDocumentProxy } from "pdfjs-dist";
import { createWorker } from "tesseract.js";
import { extractInvoiceFields, extractLineItems, parsePrintedEuroAmount } from "../../../../packages/domain/src/invoice-fields.js";
import { parseEuroToCents } from "../../../../packages/domain/src/money.js";

export type InvoiceOcrPage = { page: number; text: string; confidence: number | null; source: "native_pdf_text" | "local_ocr" | "litellm" };
export type InvoiceOcrLine = {
  description: string;
  lineTotalCents: number;
  sourcePage: number;
  confidence: number | null;
  source: "native_pdf_text" | "local_ocr" | "litellm";
};
export type InvoiceOcrResult = {
  engine: "pdfjs+tesseract.js" | "litellm";
  engineVersion: string;
  pages: InvoiceOcrPage[];
  recognizedText: string;
  lines: InvoiceOcrLine[];
  supplierName: string;
  invoiceNumber: string;
  invoiceDate: string;
  totalCents: number | null;
};

export type MandateAmountProposal = { amountCents: number; page: number; evidence: string; source: InvoiceOcrPage["source"] };

export function parseMandateAmountEdit(value: string): number | null {
  if (!value.trim()) return null;
  const amountCents = parseEuroToCents(value);
  if (amountCents <= 0) throw new RangeError("Le plafond doit être positif.");
  return amountCents;
}

export function extractMandateAmountProposal(result: InvoiceOcrResult): MandateAmountProposal | null {
  const candidates = result.pages.flatMap((page) => page.text.split(/\r?\n/).flatMap((rawLine) => {
    const line = rawLine.trim();
    if (!/\bplafond\b.{0,48}\b(?:maximal|maximum|autorise|autoris[eé]|achat|d[eé]pense)/i.test(line)) return [];
    const amounts = [...line.matchAll(/\d[\d .\u00a0\u202f]*[,.]\d{2}\s*(?:€|EUR)?/giu)];
    if (amounts.length !== 1) return [];
    const amount = parsePrintedEuroAmount(amounts[0][0].replace(/\s*(?:€|EUR)$/iu, ""));
    return amount && amount > 0 ? [{ amountCents: amount, page: page.page, evidence: line.slice(0, 1000), source: page.source }] : [];
  }));
  return candidates.length === 1 ? candidates[0] : null;
}

export function invoiceOcrNeedsSecondPass(result: InvoiceOcrResult) {
  const confidenceValues = result.pages
    .filter((page) => page.source === "local_ocr" && page.confidence !== null)
    .map((page) => page.confidence as number);
  const averageConfidence = confidenceValues.length
    ? confidenceValues.reduce((sum, confidence) => sum + confidence, 0) / confidenceValues.length
    : null;
  return !result.supplierName || !result.invoiceDate || result.totalCents === null
    || (!result.lines.length && result.recognizedText.length < 400)
    || (averageConfidence !== null && averageConfidence < 0.65);
}

const MAX_FILE_BYTES = 25 * 1024 * 1024;
const MAX_PDF_PAGES = 20;
const MAX_PAGE_PIXELS = 16_000_000;
// Measured on scanned receipts: 2.5x, 3x and 300 dpi all misread more digits than 2x.
const LOCAL_OCR_SCALE = 2;
const MAX_LITELLM_IMAGE_BYTES = 8 * 1024 * 1024;
const MAX_LITELLM_PAGES = 20;
// Sharpest first. A long document falls back to a lighter rendering that fits the size limit.
const AI_PAGE_RENDERINGS = [{ scale: 2, quality: 0.85 }, { scale: 1.5, quality: 0.78 }];

/** Sends page images to the configured agent. Callers run it on a user action, or when the administrator chose the automatic mode. */
export async function extractInvoiceWithLiteLLM(file: File, workspaceId: string): Promise<InvoiceOcrResult> {
  if (!file.size || file.size > MAX_FILE_BYTES) throw new Error("Le fichier doit faire entre 1 octet et 25 Mio.");
  let pageImages: string[];
  if (file.type === "application/pdf") {
    const pdfjs = await import("pdfjs-dist");
    pdfjs.GlobalWorkerOptions.workerSrc = `${window.location.origin}/ocr/pdf.worker.min.mjs`;
    const loadingTask = pdfjs.getDocument({ data: new Uint8Array(await file.arrayBuffer()) });
    const pdf = await loadingTask.promise;
    try {
      if (pdf.numPages > MAX_LITELLM_PAGES) throw new Error(`Le PDF dépasse la limite de ${MAX_LITELLM_PAGES} pages pour l’agent IA.`);
      let rendered: string[] | null = null;
      for (const rendering of AI_PAGE_RENDERINGS) {
        rendered = await renderPages(pdf, rendering);
        if (rendered) break;
      }
      if (!rendered) throw new Error("Les pages converties dépassent 8 Mio. Utilisez l’OCR local ou un PDF plus léger.");
      pageImages = rendered;
    } finally { await loadingTask.destroy(); }
  } else if (["image/jpeg", "image/png", "image/webp"].includes(file.type)) {
    const dataUrl = await fileToDataUrl(file);
    if (file.size > MAX_LITELLM_IMAGE_BYTES) throw new Error("L’image dépasse 8 Mio pour l’agent IA.");
    pageImages = [dataUrl];
  } else throw new Error("Formats pris en charge : PDF, JPEG, PNG et WebP.");

  const response = await fetch("/api/ocr/litellm", {
    method: "POST", headers: { "Content-Type": "application/json" }, cache: "no-store",
    body: JSON.stringify({ workspaceId, pages: pageImages }),
  });
  const body = await response.json();
  if (!response.ok) throw new Error(body.error || "L’agent IA n’a pas pu lire ce document.");
  const result = body as InvoiceOcrResult;
  // The agent leaves a field blank when it is unsure. Its own transcription may still contain it.
  const fallback = extractInvoiceFields(result.pages);
  return {
    ...result,
    supplierName: result.supplierName || fallback.supplierName,
    invoiceNumber: result.invoiceNumber || fallback.invoiceNumber,
    invoiceDate: result.invoiceDate || fallback.invoiceDate,
    totalCents: result.totalCents ?? fallback.totalCents,
  };
}

/** Returns null when the images exceed the size limit. */
async function renderPages(pdf: PDFDocumentProxy, { scale: wanted, quality }: { scale: number; quality: number }) {
  const images: string[] = [];
  let totalBytes = 0;
  for (let pageNumber = 1; pageNumber <= pdf.numPages; pageNumber += 1) {
    const page = await pdf.getPage(pageNumber);
    const base = page.getViewport({ scale: wanted });
    const scale = base.width * base.height > MAX_PAGE_PIXELS ? wanted * Math.sqrt(MAX_PAGE_PIXELS / (base.width * base.height)) : wanted;
    const viewport = page.getViewport({ scale });
    const canvas = document.createElement("canvas");
    canvas.width = Math.ceil(viewport.width); canvas.height = Math.ceil(viewport.height);
    const context = canvas.getContext("2d", { alpha: false });
    if (!context) throw new Error("Le navigateur ne peut pas préparer la page pour l’agent IA.");
    await page.render({ canvas, canvasContext: context, viewport }).promise;
    const dataUrl = canvas.toDataURL("image/jpeg", quality);
    canvas.width = 1; canvas.height = 1; page.cleanup();
    totalBytes += Math.floor(dataUrl.length * 3 / 4);
    if (totalBytes > MAX_LITELLM_IMAGE_BYTES) return null;
    images.push(dataUrl);
  }
  return images;
}

function fileToDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => typeof reader.result === "string" ? resolve(reader.result) : reject(new Error("Lecture image impossible."));
    reader.onerror = () => reject(new Error("Lecture image impossible."));
    reader.readAsDataURL(file);
  });
}

export async function extractInvoiceLocally(file: File, onProgress: (message: string) => void): Promise<InvoiceOcrResult> {
  if (!file.size || file.size > MAX_FILE_BYTES) throw new Error("Le fichier doit faire entre 1 octet et 25 Mio.");
  if (file.type !== "application/pdf" && !["image/jpeg", "image/png", "image/webp"].includes(file.type)) {
    throw new Error("Formats pris en charge : PDF, JPEG, PNG et WebP.");
  }

  const pages = file.type === "application/pdf"
    ? await recognizePdf(file, onProgress)
    : [await recognizeImage(file, onProgress)];
  const recognizedText = pages.map((page) => `--- PAGE ${page.page} ---\n${page.text}`).join("\n\n");
  const lines = pages.flatMap((page) => extractLineItems(page));
  const candidates = extractInvoiceFields(pages);
  return {
    engine: "pdfjs+tesseract.js",
    engineVersion: "pdfjs-dist 6.5.438; tesseract.js 7.0.0",
    pages,
    recognizedText,
    lines,
    ...candidates,
  };
}

function createInvoiceOcrWorker(onProgress: (message: string) => void) {
  return createWorker("fra", 1, {
    workerPath: `${window.location.origin}/ocr/worker.min.js`,
    corePath: `${window.location.origin}/ocr/core`,
    langPath: `${window.location.origin}/ocr/lang`,
    gzip: true,
    cacheMethod: "write",
    logger: (message: { status: string; progress: number }) => onProgress(progressLabel(message)),
  });
}

async function recognizeImage(file: File, onProgress: (message: string) => void) {
  const worker = await createInvoiceOcrWorker(onProgress);
  try {
    onProgress("Lecture OCR locale de l’image…");
    const result = await worker.recognize(file);
    return { page: 1, text: result.data.text, confidence: result.data.confidence / 100, source: "local_ocr" as const };
  } finally {
    await worker.terminate();
  }
}

async function recognizePdf(file: File, onProgress: (message: string) => void) {
  const pdfjs = await import("pdfjs-dist");
  pdfjs.GlobalWorkerOptions.workerSrc = `${window.location.origin}/ocr/pdf.worker.min.mjs`;
  const loadingTask = pdfjs.getDocument({
    data: new Uint8Array(await file.arrayBuffer()),
    cMapUrl: `${window.location.origin}/ocr/cmaps/`,
    cMapPacked: true,
    standardFontDataUrl: `${window.location.origin}/ocr/standard_fonts/`,
  });
  const pdf = await loadingTask.promise;
  if (pdf.numPages > MAX_PDF_PAGES) {
    await loadingTask.destroy();
    throw new Error(`Le PDF dépasse la limite de ${MAX_PDF_PAGES} pages pour l’OCR automatique.`);
  }

  const pages: InvoiceOcrPage[] = [];
  let worker: Awaited<ReturnType<typeof createWorker>> | null = null;
  try {
    for (let pageNumber = 1; pageNumber <= pdf.numPages; pageNumber += 1) {
      onProgress(`Vérification du texte PDF de la page ${pageNumber}/${pdf.numPages}…`);
      const page = await pdf.getPage(pageNumber);
      const textContent = await page.getTextContent();
      const nativeText = textContentToLines(textContent.items);
      if (hasReadableNativeText(nativeText)) {
        pages.push({ page: pageNumber, text: nativeText, confidence: null, source: "native_pdf_text" });
        page.cleanup();
        continue;
      }

      onProgress(`Rendu de la page ${pageNumber}/${pdf.numPages} pour l’OCR…`);
      const baseViewport = page.getViewport({ scale: LOCAL_OCR_SCALE });
      const pixels = baseViewport.width * baseViewport.height;
      const scale = pixels > MAX_PAGE_PIXELS ? LOCAL_OCR_SCALE * Math.sqrt(MAX_PAGE_PIXELS / pixels) : LOCAL_OCR_SCALE;
      const viewport = page.getViewport({ scale });
      const canvas = document.createElement("canvas");
      canvas.width = Math.ceil(viewport.width);
      canvas.height = Math.ceil(viewport.height);
      const context = canvas.getContext("2d", { alpha: false });
      if (!context) throw new Error("Le navigateur ne peut pas préparer la page PDF pour l’OCR.");
      await page.render({ canvas, canvasContext: context, viewport }).promise;
      worker ??= await createInvoiceOcrWorker(onProgress);
      onProgress(`Lecture OCR locale de la page ${pageNumber}/${pdf.numPages}…`);
      const result = await worker.recognize(canvas);
      pages.push({ page: pageNumber, text: result.data.text, confidence: result.data.confidence / 100, source: "local_ocr" });
      canvas.width = 1;
      canvas.height = 1;
      page.cleanup();
    }
    return pages;
  } finally {
    if (worker) await worker.terminate();
    await loadingTask.destroy();
  }
}

function textContentToLines(items: unknown[]) {
  const positioned = items
    .filter((item): item is { str: string; transform: number[] } => {
      if (!item || typeof item !== "object") return false;
      const candidate = item as { str?: unknown; transform?: unknown };
      return typeof candidate.str === "string" && Boolean(candidate.str.trim())
        && Array.isArray(candidate.transform) && candidate.transform.length >= 6
        && candidate.transform.every((part) => typeof part === "number");
    })
    .map((item) => ({ text: item.str.trim(), x: item.transform[4], y: item.transform[5] }))
    .filter((item) => Number.isFinite(item.x) && Number.isFinite(item.y))
    .sort((left, right) => right.y - left.y || left.x - right.x);
  const rows: Array<{ y: number; items: Array<{ x: number; text: string }> }> = [];
  for (const item of positioned) {
    let row = rows.find((candidate) => Math.abs(candidate.y - item.y) <= 2.5);
    if (!row) { row = { y: item.y, items: [] }; rows.push(row); }
    row.items.push({ x: item.x, text: item.text });
  }
  return rows.map((row) => row.items.sort((left, right) => left.x - right.x).map((item) => item.text).join(" ")).join("\n");
}

function hasReadableNativeText(text: string) {
  const compact = text.replace(/\s+/g, " ").trim();
  const readableCharacters = (compact.match(/[\p{L}\p{N}]/gu) ?? []).length;
  return compact.length >= 32 && readableCharacters >= 16 && readableCharacters / compact.length >= 0.3;
}

function progressLabel(message: { status: string; progress: number }) {
  if (message.status === "recognizing text") return `Reconnaissance locale : ${Math.round(message.progress * 100)} %…`;
  return "Préparation du moteur OCR local…";
}
