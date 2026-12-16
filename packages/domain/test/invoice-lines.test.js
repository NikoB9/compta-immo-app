import assert from "node:assert/strict";
import test from "node:test";
import { extractLineItems } from "../src/invoice-fields.js";
import { lineAmountsDiffer, linesTotalWithTax, readLineDetails } from "../src/invoice-lines.js";

test("keeps the details a machine read and leaves unusable ones blank", () => {
  assert.deepEqual(readLineDetails({ quantity: "2,50", unit: " m² ", unitPriceCents: 1250.4, amountBasis: "before_tax", taxRateBasisPoints: 550, taxAmountCents: 172 }),
    { quantity: "2.5", unit: "m²", unitPriceCents: 1250, amountBasis: "before_tax", taxRateBasisPoints: 550, taxAmountCents: 172 });
  assert.equal(readLineDetails({ quantity: 100 }).quantity, "100");
  assert.deepEqual(readLineDetails({ quantity: "deux", unit: 3, unitPriceCents: -5, amountBasis: "HT", taxRateBasisPoints: 20_000, taxAmountCents: null }),
    { quantity: null, unit: null, unitPriceCents: null, amountBasis: "unknown", taxRateBasisPoints: null, taxAmountCents: null });
  assert.equal(readLineDetails({ quantity: 0 }).quantity, null);
});

test("reports a line whose quantity and unit price do not give its total", () => {
  assert.equal(lineAmountsDiffer({ quantity: "3", unitPriceCents: 139, lineTotalCents: 417 }), false);
  assert.equal(lineAmountsDiffer({ quantity: "100", unitPriceCents: 3, lineTotalCents: 345 }), false, "printed unit price is rounded");
  assert.equal(lineAmountsDiffer({ quantity: "2", unitPriceCents: 1000, lineTotalCents: 1800 }), true);
  assert.equal(lineAmountsDiffer({ quantity: null, unitPriceCents: 1000, lineTotalCents: 1800 }), false);
});

test("adds lines up with tax only when every line says enough", () => {
  const ht = (lineTotalCents, taxRateBasisPoints) => ({ lineTotalCents, amountBasis: "before_tax", taxRateBasisPoints });
  assert.equal(linesTotalWithTax([ht(1000, 2000), ht(2000, 1000), { lineTotalCents: 500, amountBasis: "after_tax", taxRateBasisPoints: null }]), 3900);
  assert.equal(linesTotalWithTax([ht(1000, 2000), { ...ht(9900, 2000), reviewStatus: "excluded" }]), 1200);
  assert.equal(linesTotalWithTax([ht(1000, null)]), null);
  assert.equal(linesTotalWithTax([{ lineTotalCents: 1000, amountBasis: "unknown", taxRateBasisPoints: 2000 }]), null);
  assert.equal(linesTotalWithTax([]), null);
});

test("the local reading keeps a quantity and a unit price only when they give the printed total", () => {
  const read = (text) => extractLineItems({ page: 1, text, confidence: null, source: "local_ocr" }).map(({ quantity, unitPriceCents }) => [quantity, unitPriceCents]);
  assert.deepEqual(read("1 01500000 Disjoncteur fictif 4.08 1 4.08 20.00 4.90 4.90"), [["1", 490]]);
  assert.deepEqual(read("221100 GANTS EXEMPLE 2 1,32 1,59 3,18 0,00 3,18 2"), [["2", 159]]);
  assert.deepEqual(read("5063000000001 TIGE EXEMPLE 1,16 1,39 3 4,17 V5"), [["3", 139]]);
  assert.deepEqual(read("Parquet fictif 2,50 m² 12,00 € 30,00 €"), [["2.5", 1200]]);
  assert.deepEqual(read("Peinture fictive 2 12,00 20,00"), [[null, null]]);
  assert.deepEqual(read("Peinture fictive 20,00"), [[null, null]]);
});
