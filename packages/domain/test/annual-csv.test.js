import assert from "node:assert/strict";
import test from "node:test";
import { parseAnnualLedgerCsv, serializeAnnualLedgerCsv, serializeReadableLedgerCsv } from "../src/annual-csv.js";

const entries = [
  {
    id: "entry-2",
    taxYear: 2026,
    occurredOn: "2026-04-09",
    entryType: "expense",
    description: "Peinture; murs du séjour",
    categoryCode: "materials",
    amountCents: 2575,
    currency: "EUR",
    buildingRef: "building-a",
    unitRef: "unit-2",
    documentRef: "document-a",
    reviewStatus: "confirmed",
  },
  {
    id: "entry-1",
    taxYear: 2026,
    occurredOn: "2026-02-10",
    entryType: "income",
    description: "Loyer \"janvier\"\ncomplément",
    categoryCode: "rent",
    amountCents: 75000,
    currency: "EUR",
    buildingRef: "building-a",
    unitRef: null,
    documentRef: null,
    reviewStatus: "needs_review",
  },
  {
    id: "entry-other-year",
    taxYear: 2025,
    occurredOn: "2025-12-03",
    entryType: "expense",
    description: "Out of year",
    categoryCode: "fees",
    amountCents: 100,
    currency: "EUR",
  },
];

test("a label that looks like a formula is neutralised and comes back unchanged", () => {
  for (const description of ["=2+2", "  +3", "- 10 % de remise", "@mention", "＝1", "'=2+2", "''-3", "'déjà cité", "l'eau; \"chaude\""]) {
    const csv = serializeAnnualLedgerCsv(2026, [{ ...entries[0], description }]);
    const cell = csv.split("\r\n")[1].split(";")[5].replace(/^"/u, "");
    assert.doesNotMatch(cell, /^\s*[=+\-@＝]/u);
    const result = parseAnnualLedgerCsv(csv, { expectedTaxYear: 2026 });
    assert.deepEqual(result.errors, []);
    assert.equal(result.rows[0].description, description);
  }
});

test("the readable export is in French, in euros, and leaves excluded entries out", () => {
  const csv = serializeReadableLedgerCsv(2026, [
    { ...entries[0], categoryLabel: "Matériaux", paidBy: "mandatary", documents: [{ id: "doc-1", originalFilename: "facture.pdf" }, { id: "doc-2", originalFilename: "preuve.pdf" }] },
    { ...entries[1], description: "-Loyer" },
    { ...entries[0], id: "hidden", description: "Doublon", reviewStatus: "excluded" },
  ], { propertyName: () => "Maison, 1 rue Fictive, 00000 Ville", documentUrl: (id) => `https://example.test/${id}` });
  assert.equal(csv, "\ufeff" + [
    "Date;Type;Bien;Appartement;Libellé;Catégorie;Recette (€);Dépense (€);Part administrative (€);Payé par;Statut;Pièces;Lien de la première pièce",
    "10/02/2026;Recette;Maison, 1 rue Fictive, 00000 Ville;;'-Loyer;rent;750,00;;750,00;;À vérifier;;",
    '09/04/2026;Dépense;Maison, 1 rue Fictive, 00000 Ville;unit-2;"Peinture; murs du séjour";Matériaux;;25,75;25,75;Mandataire;Vérifiée;facture.pdf, preuve.pdf;https://example.test/doc-1',
    "",
  ].join("\r\n"));
});

test("annual CSV exports only the selected year in stable order", () => {
  const csv = serializeAnnualLedgerCsv(2026, entries);
  const result = parseAnnualLedgerCsv(csv, { expectedTaxYear: 2026 });

  assert.equal(csv.charCodeAt(0), 0xfeff);
  assert.deepEqual(result.errors, []);
  assert.equal(result.rows.length, 2);
  assert.deepEqual(result.rows.map(({ id }) => id), ["entry-1", "entry-2"]);
  assert.equal(result.rows[1].description, "Peinture; murs du séjour");
  assert.equal(result.rows[0].description, "Loyer \"janvier\"\ncomplément");
  assert.equal(result.rows[1].reviewStatus, "needs_review");
  assert.equal(result.rows[1].sourceReviewStatus, "confirmed");
});

test("annual CSV v2 preserves administrative and internal shares", () => {
  const entry = { ...entries[0], amountCents: 10000, administrativeAmountCents: 7200, internalOnlyCents: 2800 };
  const result = parseAnnualLedgerCsv(serializeAnnualLedgerCsv(2026, [entry]), { expectedTaxYear: 2026 });
  assert.deepEqual(result.errors, []);
  assert.equal(result.rows[0].administrativeAmountCents, 7200);
  assert.equal(result.rows[0].internalOnlyCents, 2800);
  assert.equal(result.rows[0].amountCents, 10000);
});

test("annual CSV v1 imports with the full amount in the administrative share", () => {
  const csv = [
    "schema_version;entry_id;tax_year;occurred_on;entry_type;description;category_code;amount_cents;currency;building_ref;unit_ref;document_ref;review_status",
    "ledger-v1;old-entry;2026;2026-03-01;expense;Old format;repairs;2500;EUR;;;;confirmed",
  ].join("\n");
  const result = parseAnnualLedgerCsv(csv);
  assert.deepEqual(result.errors, []);
  assert.equal(result.rows[0].administrativeAmountCents, 2500);
  assert.equal(result.rows[0].internalOnlyCents, 0);
  assert.equal(result.rows[0].reviewStatus, "needs_review");
});

test("annual CSV imports quoted comma-separated input with a review gate", () => {
  const csv = [
    "schema_version,entry_id,tax_year,occurred_on,entry_type,description,category_code,amount_cents,currency,building_ref,unit_ref,document_ref,review_status",
    'ledger-v1,external-1,2026,2026-05-01,expense,"Paint, brushes",materials,1234,EUR,building-a,,doc-1,confirmed',
  ].join("\r\n");
  const result = parseAnnualLedgerCsv(csv, { expectedTaxYear: 2026 });

  assert.deepEqual(result.errors, []);
  assert.equal(result.delimiter, ",");
  assert.equal(result.rows[0].description, "Paint, brushes");
  assert.equal(result.rows[0].reviewStatus, "needs_review");
  assert.equal(result.canImport, true);
});

test("annual CSV reports invalid rows and refuses a mismatched year", () => {
  const csv = [
    "schema_version;entry_id;tax_year;occurred_on;entry_type;description;category_code;amount_cents;currency;building_ref;unit_ref;document_ref;review_status",
    "ledger-v1;entry-a;2025;2025-04-01;expense;Item;repairs;125;EUR;;;;draft",
    "ledger-v1;entry-b;2026;2026-13-01;expense;Broken date;repairs;100;EUR;;;;draft",
  ].join("\n");
  const result = parseAnnualLedgerCsv(csv, { expectedTaxYear: 2026 });

  assert.equal(result.rows.length, 0);
  assert.equal(result.canImport, false);
  assert.deepEqual(result.errors.map(({ row, field }) => [row, field]), [
    [2, "tax_year"],
    [3, "occurred_on"],
  ]);
});

test("annual CSV rejects duplicate IDs, ragged rows, and unversioned headers", () => {
  const header = "schema_version;entry_id;tax_year;occurred_on;entry_type;description;category_code;amount_cents;currency;building_ref;unit_ref;document_ref;review_status";
  const row = "ledger-v1;same-id;2026;2026-05-01;expense;Item;repairs;125;EUR;;;;draft";
  const duplicate = parseAnnualLedgerCsv(`${header}\n${row}\n${row}`);
  assert.equal(duplicate.canImport, false);
  assert.equal(duplicate.errors[0].field, "entry_id");

  assert.equal(parseAnnualLedgerCsv(`${header}\nledger-v1;broken`).canImport, false);
  assert.equal(parseAnnualLedgerCsv("entry_id;amount\n1;100").errors[0].field, "schema_version");
  assert.equal(parseAnnualLedgerCsv(`${header}\nledger-v1;"unfinished`).errors[0].field, "csv");
});

test("annual CSV serialization rejects inconsistent paid amounts and invalid years", () => {
  assert.throws(() => serializeAnnualLedgerCsv(2026, [{
    id: "bad-entry",
    taxYear: 2026,
    occurredOn: "2026-06-01",
    entryType: "expense",
    description: "Amount too precise",
    categoryCode: "fees",
    amountCents: 1.5,
    currency: "EUR",
  }]), { name: "RangeError" });
  assert.throws(() => serializeAnnualLedgerCsv(2201, []), { name: "RangeError" });
  assert.throws(() => serializeAnnualLedgerCsv(2026, [{
    ...entries[0], amountCents: 100, administrativeAmountCents: 80, internalOnlyCents: 30,
  }]), { name: "RangeError" });
});
