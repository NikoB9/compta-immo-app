import assert from "node:assert/strict";
import test from "node:test";
import { allocatedRows, allocationProblem, formatAllocationsCell, parseAllocationsCell, unallocatedCents } from "../src/allocations.js";
import { parseAnnualLedgerCsv, serializeAnnualLedgerCsv, serializeReadableLedgerCsv } from "../src/annual-csv.js";
import { summarizeYear } from "../src/annual-totals.js";

const salt = { categoryCode: "2044-222", categoryLabel: "Non déductible", amountCents: 6293 };
const part = { categoryCode: "2044-224", categoryLabel: "Travaux", amountCents: 209 };

test("a receipt of 65,02 € splits exactly into 62,93 € and 2,09 €", () => {
  assert.equal(allocationProblem(6502, [salt, part]), null);
  assert.equal(unallocatedCents(6502, [salt, part]), 0);
});

test("a split that does not add up to the cent, or repeats a rubric, is refused", () => {
  assert.equal(allocationProblem(6502, [salt, { ...part, amountCents: 208 }]), "Il reste 0,01\u00a0€ à répartir.");
  assert.equal(allocationProblem(6502, [salt, { ...part, amountCents: 210 }]), "Les parts dépassent le montant de 0,01\u00a0€.");
  assert.equal(unallocatedCents(6502, [salt]), 209);
  assert.equal(allocationProblem(6502, [{ ...salt, amountCents: 6502 }]), "Répartissez le montant sur au moins deux rubriques.");
  assert.equal(allocationProblem(6502, [salt, { ...part, categoryCode: "2044-222" }]), "Chaque rubrique ne peut apparaître qu’une fois. Additionnez ses parts.");
  assert.equal(allocationProblem(6502, [salt, { ...part, categoryCode: "" }]), "Choisissez la rubrique de chaque part.");
  assert.equal(allocationProblem(6502, [{ ...salt, amountCents: 6502 }, { ...part, amountCents: 0 }]), "Chaque part doit avoir un montant positif.");
  assert.equal(allocationProblem(6502, [salt, { ...part, amountCents: 2.09 }]), "Chaque part doit avoir un montant positif.");
  assert.match(allocationProblem(21, Array.from({ length: 21 }, (_, index) => ({ categoryCode: `C${index}`, amountCents: 1 }))), /21|20 rubriques/);
});

const receipt = {
  id: "invoice-payment-1", taxYear: 2026, occurredOn: "2026-03-02", entryType: "expense", description: "Paiement facture Brico", currency: "EUR",
  amountCents: 6502, administrativeAmountCents: 6502, internalOnlyCents: 0, categoryCode: null, reviewStatus: "needs_review", buildingRef: "a",
  allocations: [salt, part], documents: [{ id: "doc", originalFilename: "ticket.pdf" }],
};
const rent = { ...receipt, id: "rent", entryType: "income", description: "Loyer", amountCents: 50000, administrativeAmountCents: 50000, categoryCode: "LOY", categoryLabel: "Loyers", allocations: [] };

test("category totals count each part in its rubric, and the year totals do not change", () => {
  const summary = summarizeYear([receipt, rent]);
  assert.deepEqual(summary.total, { incomeCents: 50000, expenseCents: 6502, balanceCents: 43498 });
  assert.deepEqual(summary.byCategory, [
    { entryType: "income", code: "LOY", label: "Loyers", totalCents: 50000, administrativeCents: 50000, count: 1 },
    { entryType: "expense", code: "2044-222", label: "Non déductible", totalCents: 6293, administrativeCents: 6293, count: 1 },
    { entryType: "expense", code: "2044-224", label: "Travaux", totalCents: 209, administrativeCents: 209, count: 1 },
  ]);
  assert.equal(summary.toReviewCount, 2);
});

test("the readable register gives one row per part, so a spreadsheet sums each rubric", () => {
  assert.deepEqual(allocatedRows([receipt]).map(({ id, amountCents, categoryCode }) => [id, amountCents, categoryCode]),
    [["invoice-payment-1#1", 6293, "2044-222"], ["invoice-payment-1#2", 209, "2044-224"]]);
  const readable = serializeReadableLedgerCsv(2026, [receipt], { propertyName: () => "Bien", documentUrl: (id) => `/d/${id}` }).split("\r\n");
  assert.equal(readable.length, 4);
  assert.match(readable[1], /;Non déductible;;62,93;62,93;/);
  assert.match(readable[2], /;Travaux;;2,09;2,09;/);
});

test("the backup keeps a split entry on one row, and imports it back as the same entry with its parts", () => {
  const backup = serializeAnnualLedgerCsv(2026, [receipt, rent]);
  const lines = backup.split("\r\n");
  assert.equal(lines.length, 4);
  assert.match(lines[0], /;review_status;allocations$/);
  assert.match(lines[1], /^ledger-v3;invoice-payment-1;2026;2026-03-02;expense;Paiement facture Brico;;6502;6502;0;EUR;a;;;needs_review;2044-222:6293\|2044-224:209$/);
  assert.match(lines[2], /^ledger-v3;rent;.*;LOY;50000;.*;needs_review;$/);
  const result = parseAnnualLedgerCsv(backup, { expectedTaxYear: 2026 });
  assert.deepEqual(result.errors, []);
  assert.deepEqual(result.rows.map(({ id, amountCents, categoryCode, allocations }) => [id, amountCents, categoryCode, allocations]), [
    ["invoice-payment-1", 6502, null, [{ categoryCode: "2044-222", amountCents: 6293 }, { categoryCode: "2044-224", amountCents: 209 }]],
    ["rent", 50000, "LOY", []],
  ]);
});

test("a backup whose parts are malformed or do not split the amount is refused", () => {
  const backup = serializeAnnualLedgerCsv(2026, [receipt]);
  const errors = (cell, line = backup) => parseAnnualLedgerCsv(line.replace("2044-222:6293|2044-224:209", cell)).errors.map(({ field, message }) => [field, message]);
  assert.deepEqual(errors("2044-222:6293|2044-224:208"), [["allocations", "Il reste 0,01\u00a0€ à répartir."]]);
  assert.deepEqual(errors("2044-222:6502"), [["allocations", "Répartissez le montant sur au moins deux rubriques."]]);
  for (const cell of ["2044-222:62,93|2044-224:209", "2044-222|2044-224:209", "2044 222:6293|2044-224:209", "2044-222:6293||2044-224:209"]) {
    assert.equal(errors(cell)[0][0], "allocations", cell);
  }
  assert.deepEqual(errors("2044-222:6293|2044-224:209", backup.replace(";Paiement facture Brico;;", ";Paiement facture Brico;2044-222;")).map(([field]) => field), ["category_code"]);
  assert.deepEqual(parseAllocationsCell(formatAllocationsCell([salt, part])), [{ categoryCode: "2044-222", amountCents: 6293 }, { categoryCode: "2044-224", amountCents: 209 }]);
  assert.deepEqual(parseAllocationsCell(""), []);
});

test("a ledger-v2 backup still imports, without parts", () => {
  const backup = serializeAnnualLedgerCsv(2026, [rent]).split("\r\n").map((line) => line.replace(/;allocations$/u, "").replace(/^ledger-v3(.*);$/u, "ledger-v2$1")).join("\r\n");
  const result = parseAnnualLedgerCsv(backup, { expectedTaxYear: 2026 });
  assert.deepEqual(result.errors, []);
  assert.deepEqual(result.rows.map(({ id, allocations }) => [id, allocations]), [["rent", []]]);
});
