import assert from "node:assert/strict";
import test from "node:test";
import { extractMandateAmountProposal, parseMandateAmountEdit } from "../../../web/src/app/chantiers/invoice-ocr.ts";

function ocrResult(...pages) {
  return {
    engine: "pdfjs+tesseract.js",
    engineVersion: "test",
    pages: pages.map((text, index) => ({ page: index + 1, text, confidence: null, source: "native_pdf_text" })),
    recognizedText: pages.join("\n"),
    lines: [],
    supplierName: "",
    invoiceNumber: "",
    invoiceDate: "",
    totalCents: null,
  };
}

test("extracts an explicit French maximum ceiling with euro cents", () => {
  const proposal = extractMandateAmountProposal(ocrResult("Plafond maximal autorisé TTC : 1 250,00 €"));
  assert.equal(proposal?.amountCents, 125_000);
  assert.equal(proposal?.page, 1);
  assert.equal(proposal?.evidence, "Plafond maximal autorisé TTC : 1 250,00 €");
});

test("recognizes an authorized purchase ceiling written in EUR", () => {
  const proposal = extractMandateAmountProposal(ocrResult("Plafond d'achat TTC : 2 500,00 EUR"));
  assert.equal(proposal?.amountCents, 250_000);
});

test("refuses multiple amounts on one ceiling line", () => {
  assert.equal(extractMandateAmountProposal(ocrResult("Plafond maximum : 1 250,00 € ou 1 500,00 €")), null);
});

test("refuses multiple ceiling lines across pages", () => {
  assert.equal(extractMandateAmountProposal(ocrResult("Plafond maximal : 1 250,00 €", "Plafond autorisé : 1 500,00 €")), null);
});

test("returns no proposal without an explicit ceiling", () => {
  assert.equal(extractMandateAmountProposal(ocrResult("Total des achats : 1 250,00 €")), null);
  assert.equal(extractMandateAmountProposal(ocrResult("Plafond maximal à convenir")), null);
});

test("keeps a human correction as the amount to store", () => {
  const proposal = extractMandateAmountProposal(ocrResult("Plafond maximal : 1 250,00 €"));
  assert.equal(proposal?.amountCents, 125_000);
  assert.equal(parseMandateAmountEdit("1 300,00"), 130_000);
  assert.equal(parseMandateAmountEdit(""), null);
  assert.throws(() => parseMandateAmountEdit("0"), RangeError);
});
