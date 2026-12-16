import assert from "node:assert/strict";
import test from "node:test";
import { extractInvoiceFields, extractLineItems } from "../src/invoice-fields.js";

const page = (text, source = "native_pdf_text") => ({ page: 1, text, confidence: null, source });
const read = (text) => extractInvoiceFields([page(text)]);

test("reads a marketplace invoice with accented labels and a written date", () => {
  assert.deepEqual(read(`Facture
Payé
Référence de paiement 12cZeuOxeZm
Vendu par Boutique Fictive
Date de la facture/Date de la livraison 02 mai 2024
Numéro de la facture FR4TESTAEUI
Total à payer 69,43 €
Amazon EU S.à r.l. - 38 avenue Exemple`), {
    supplierName: "Boutique Fictive", invoiceNumber: "FR4TESTAEUI", invoiceDate: "2024-05-02", totalCents: 6943,
  });
});

test("identifies a merchant by SIREN when the scanned logo is unreadable", () => {
  const fields = read(`Page: 1 of 1
DEPO
VILLE Informations
Rue Exemple Date facture: 11/12/2026
Date ticket: 08/12/2026
SIRET: 45164790300678
Facture n° 305900000001
Total à payer 55,00 €`);
  assert.deepEqual(fields, { supplierName: "Brico Dépôt", invoiceNumber: "305900000001", invoiceDate: "2026-12-11", totalCents: 5500 });
});

test("keeps the tax-inclusive total, not the net, the VAT or a discount line", () => {
  assert.equal(read(`Total hors TVA 41,21 €
Total TVA 6,52 €
Total TTC sans remise 50,00 €
Total TTC 47,73 €`).totalCents, 4773);
  assert.equal(read("Total HT : 1.099,04 EUR\nMontant TVA : 219,81 EUR\nTotal TTC : 1.318,85 EUR").totalCents, 131885);
});

test("does not merge a voucher number with the following amount", () => {
  assert.equal(read("Montant net 61,42 EUR Avoir 0024030120112 29,90 EUR\n2 20,00 % 61,42 12,28 Total 73,70 EUR").totalCents, 7370);
});

test("corrects one misread digit with the printed net and VAT", () => {
  assert.equal(read("Total à payer 19,30 €\nV5 TVA 20,00% 16,58 3,32 19,90").totalCents, 1990);
  assert.equal(read("Total TTC 18,03 €\nTVA 20,00% 15,03 3,01").totalCents, 1803, "one cent is rounding");
});

test("prefers the invoice date over order, due and next-invoice dates", () => {
  assert.equal(read(`Commande du : 27.05.2024
Date d'échéance : 30/06/2024
Date de facture : 29.05.2024
Votre prochaine facture : 03/07/2024`).invoiceDate, "2024-05-29");
  assert.equal(read("FACTURE D'ÉLECTRICITÉ DU 08 FÉVR. 2025\nDate anniversaire contrat :25/04/2026").invoiceDate, "2025-02-08");
  assert.equal(read("Date facture: 25/14/2026").invoiceDate, "", "an impossible date stays blank");
});

test("reads spaced, next-line and boxed invoice numbers", () => {
  assert.equal(read("FACTURE N° 022 - 045910").invoiceNumber, "022-045910");
  assert.equal(read("Facture n°\nF20240000001\nCommande n°BC20240000002 du 20-09-2024").invoiceNumber, "F20240000001");
  const boxed = read("FACTURE |\n(Date (N° Facture ( N° Client ) |\n25/11/2026 )( 121100 )( 131600) |\nBL n° AB-236000 du 24/11/2026");
  assert.equal(boxed.invoiceNumber, "121100");
  assert.equal(boxed.invoiceDate, "2026-11-25");
});

test("leaves an unknown supplier blank instead of naming the buyer or a heading", () => {
  assert.equal(read("Page: 1 of 1\nM. ET MME EXEMPLE\nRéférence client : 123\nTotal TTC 10,00 €").supplierName, "");
  assert.equal(read("FACTURE\nAdresse de livraison Adresse de facturation\nClient Fictif, 12 rue Exemple\nTotal 10,00 €").supplierName, "");
});

test("names an unlisted company from its legal form or its website", () => {
  assert.equal(read("Facture\nSARL BOIS FICTIF\n12 rue Exemple").supplierName, "BOIS FICTIF");
  assert.equal(read("FACTURE N°2024-39\ntoiture-exemple.fr").supplierName, "Toiture Exemple");
});

test("proposes the full total when a deposit was paid", () => {
  assert.equal(read("Total HT 1000,00\nTVA 200,00\nTotal TTC 1200,00\nAcompte 400,00\nNet à payer 800,00").totalCents, 120_000);
});

test("finds the tax-inclusive amount in a row of totals", () => {
  assert.equal(read("Total HT Total TVA Total TTC\n345,00 € 69,00 € 414,00 €").totalCents, 41_400);
  assert.equal(read("Total HT TVA Total TTC\n250,00 50,00 300,00").totalCents, 30_000);
});

test("keeps the issuer when a known shop is only mentioned", () => {
  assert.equal(read(`MARTIN FICTIF SARL\n1 rue Exemple\n${"Ligne\n".repeat(12)}Pose de carrelage fourni par Leroy Merlin 500,00`).supplierName, "MARTIN FICTIF");
  assert.equal(read("MARTIN FICTIF SARL\nPose de carrelage fourni par Leroy Merlin 500,00").supplierName, "MARTIN FICTIF");
});

test("reads columns separated by tabs", () => {
  assert.equal(read("Net à payer\t120,00 €").totalCents, 12_000);
  assert.equal(read("Total TTC\t2\t120,00 €").totalCents, 12_000);
});

test("reads widely spaced columns without freezing the page", () => {
  const started = performance.now();
  const [line] = extractLineItems(page(`Ref${"          12".repeat(12)}          abc          12,00`));
  assert.equal(line.lineTotalCents, 1200);
  assert.ok(performance.now() - started < 1000);
});

test("extracts item totals without quantities, rates, eco-contributions or payments", () => {
  const lines = extractLineItems(page(`1 01500000 Disjoncteur fictif 4.08 1 4.08 20.00 4.90 4.90
TTC : 0.49 € / HT : 0.49 €
221100 GANTS EXEMPLE 2 1,32 1,59 3,18 0,00 3,18 2
5063000000001 TIGE EXEMPLE 1,16 1,39 3 4,17 V5
Total à payer 12,25 €
Carte bancaire 12,25 €`));
  assert.deepEqual(lines.map((line) => [line.description, line.lineTotalCents]), [
    ["1 01500000 Disjoncteur fictif", 490], ["221100 GANTS EXEMPLE", 318], ["5063000000001 TIGE EXEMPLE", 417],
  ]);
});
