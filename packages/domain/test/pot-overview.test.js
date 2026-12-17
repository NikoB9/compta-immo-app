import assert from "node:assert/strict";
import test from "node:test";
import { describePot, mandateCeilings } from "../src/pot-overview.js";
import { reconcileDebours } from "../src/reconcile-debours.js";

const TODAY = "2026-12-17";
const empty = { advances: [], reimbursements: [], supplierRefunds: [], returns: [], invoices: [], supplierPayments: [] };
const imported = { imported: true, status: "imported", amountLimitCents: 500_000, amountLimitReviewStatus: "confirmed" };
const signed = (/** @type {number} */ amountLimitCents, effectiveOn = "2026-01-01", expiresOn = "2027-01-01") => ({ status: "signed", mandateData: { amountLimitCents, effectiveOn, expiresOn } });
const payment = (/** @type {"owner" | "mandatary"} */ paidBy, amountCents = 6_907, occurredOn = "2026-12-10") => ({ invoiceId: "a", paidBy, amountCents, occurredOn });
const pot = (/** @type {object[]} */ mandates, /** @type {ReturnType<typeof payment>[]} */ payments, extra = {}) => describePot(
  reconcileDebours({ ...empty, invoices: [{ id: "a", totalCents: 1_000_000 }, { id: "b", totalCents: 1_000_000 }], supplierPayments: payments, ...extra }),
  mandateCeilings(mandates, TODAY).validated, payments,
);

test("an invoice paid by the owner never becomes a debt to the mandatary", () => {
  assert.deepEqual(pot([imported], [payment("owner")]), {
    usedCents: 0, toReimburseCents: 0, settledCents: 0, ceiling: { totalCents: 500_000, availableCents: 500_000, notInForceCents: 0, exceededCents: 0 },
  });
  assert.deepEqual(pot([imported], [payment("mandatary")]), {
    usedCents: 6_907, toReimburseCents: 6_907, settledCents: 0, ceiling: { totalCents: 500_000, availableCents: 493_093, notInForceCents: 0, exceededCents: 0 },
  });
});

test("a reimbursement settles the spending without giving the ceiling back", () => {
  assert.deepEqual(pot([signed(25_000)], [payment("mandatary", 30_000)], { reimbursements: [{ amountCents: 20_000 }] }), {
    usedCents: 30_000, toReimburseCents: 10_000, settledCents: 20_000, ceiling: { totalCents: 25_000, availableCents: 0, notInForceCents: 0, exceededCents: 5_000 },
  });
});

test("only confirmed or fully signed mandates count in the ceiling", () => {
  const { validated, pending } = mandateCeilings([
    imported, signed(100_000), { ...imported, amountLimitReviewStatus: "needs_review" },
    { ...signed(70_000), status: "to_sign" }, { ...imported, archivedAt: "2026-12-01" },
  ], TODAY);
  assert.deepEqual(validated.map((item) => item.ceilingCents), [500_000, 100_000]);
  assert.equal(pending.length, 2);
  assert.equal(pot([], []).ceiling, null);
});

test("what an expired mandate has left cannot be spent", () => {
  const mandates = [signed(500_000, "2026-01-01", "2026-06-30"), signed(200_000, "2026-12-01")];
  assert.deepEqual(pot(mandates, []).ceiling, { totalCents: 700_000, availableCents: 200_000, notInForceCents: 500_000, exceededCents: 0 });
  // Spending made under the old mandate leaves the new one whole, spending made since does not.
  const ceiling = pot(mandates, [payment("mandatary", 400_000, "2026-05-01"), payment("mandatary", 50_000, "2026-12-05")]).ceiling;
  assert.deepEqual(ceiling, { totalCents: 700_000, availableCents: 150_000, notInForceCents: 100_000, exceededCents: 0 });
});

test("a refund lowers the mandate use only for an invoice the mandatary paid", () => {
  const refund = (/** @type {string} */ invoiceId) => ({ supplierRefunds: [{ amountCents: 4_000, receivedBy: "mandatary", invoiceId }] });
  assert.equal(pot([imported], [payment("mandatary", 10_000)], refund("a")).usedCents, 6_000);
  assert.equal(pot([imported], [payment("mandatary", 10_000), { ...payment("owner", 10_000), invoiceId: "b" }], refund("b")).usedCents, 10_000);
});
