import assert from "node:assert/strict";
import test from "node:test";
import { summarizeYear } from "../src/annual-totals.js";

const entry = (entryType, amountCents, more = {}) => ({ entryType, amountCents, reviewStatus: "needs_review", buildingRef: "a", ...more });

test("totals ignore excluded entries and keep the administrative share apart", () => {
  const summary = summarizeYear([
    entry("income", 65000, { categoryCode: "LOY", categoryLabel: "Loyers", reviewStatus: "confirmed" }),
    entry("income", 60000, { categoryCode: "LOY", categoryLabel: "Loyers", buildingRef: "b" }),
    entry("expense", 10000, { administrativeAmountCents: 7200, categoryCode: "TRX", categoryLabel: "Travaux" }),
    entry("expense", 18000, { categoryCode: "ASS", categoryLabel: "Assurance", reviewStatus: "draft" }),
    entry("expense", 500, {}),
    entry("expense", 99900, { reviewStatus: "excluded" }),
  ]);
  assert.deepEqual(summary.total, { incomeCents: 125000, expenseCents: 28500, balanceCents: 96500 });
  assert.deepEqual(summary.administrative, { incomeCents: 125000, expenseCents: 25700, balanceCents: 99300 });
  assert.deepEqual(summary.byCategory, [
    { entryType: "income", code: "LOY", label: "Loyers", totalCents: 125000, administrativeCents: 125000, count: 2 },
    { entryType: "expense", code: "ASS", label: "Assurance", totalCents: 18000, administrativeCents: 18000, count: 1 },
    { entryType: "expense", code: "TRX", label: "Travaux", totalCents: 10000, administrativeCents: 7200, count: 1 },
    { entryType: "expense", code: null, label: null, totalCents: 500, administrativeCents: 500, count: 1 },
  ]);
  assert.deepEqual(summary.byProperty, [
    { buildingRef: "a", incomeCents: 65000, expenseCents: 28500, balanceCents: 36500 },
    { buildingRef: "b", incomeCents: 60000, expenseCents: 0, balanceCents: 60000 },
  ]);
  assert.equal(summary.toReviewCount, 4);
  assert.equal(summary.excludedCount, 1);
});

test("an empty year has zero totals", () => {
  assert.deepEqual(summarizeYear([]), {
    total: { incomeCents: 0, expenseCents: 0, balanceCents: 0 }, administrative: { incomeCents: 0, expenseCents: 0, balanceCents: 0 },
    byCategory: [], byProperty: [], toReviewCount: 0, excludedCount: 0,
  });
});
