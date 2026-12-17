import assert from "node:assert/strict";
import test from "node:test";
import { describePot, mandateCeilings } from "../src/pot-overview.js";
import { reconcileDebours } from "../src/reconcile-debours.js";

const empty = { advances: [], reimbursements: [], supplierRefunds: [], returns: [], invoices: [], supplierPayments: [] };
const imported = { imported: true, status: "imported", amountLimitCents: 500_000, amountLimitReviewStatus: "confirmed" };

test("an invoice paid by the owner never becomes a debt to the mandatary", () => {
  const invoices = [{ id: "a", totalCents: 6_907 }];
  const pay = (/** @type {"owner" | "mandatary"} */ paidBy) => reconcileDebours({ ...empty, invoices, supplierPayments: [{ amountCents: 6_907, invoiceId: "a", paidBy }] });
  const { validated } = mandateCeilings([imported]);

  assert.equal(pay("owner").ownerOwesMandataryCents, 0);
  assert.equal(pay("owner").supplierPaymentsFromOwnerCents, 6_907);
  assert.deepEqual(describePot(pay("owner"), validated), {
    ceilingCents: 500_000, usedCents: 0, toReimburseCents: 0, settledCents: 0, availableCents: 500_000, exceededCents: 0,
  });
  assert.deepEqual(describePot(pay("mandatary"), validated), {
    ceilingCents: 500_000, usedCents: 6_907, toReimburseCents: 6_907, settledCents: 0, availableCents: 493_093, exceededCents: 0,
  });
});

test("a reimbursement settles the spending without giving the ceiling back", () => {
  const summary = reconcileDebours({
    ...empty, invoices: [{ id: "a", totalCents: 30_000 }], reimbursements: [{ amountCents: 20_000 }],
    supplierPayments: [{ amountCents: 30_000, invoiceId: "a", paidBy: "mandatary" }],
  });
  assert.equal(summary.reimbursedCents, 20_000);
  assert.deepEqual(describePot(summary, [{ ceilingCents: 25_000 }]), {
    ceilingCents: 25_000, usedCents: 30_000, toReimburseCents: 10_000, settledCents: 20_000, availableCents: 0, exceededCents: 5_000,
  });
});

test("only confirmed or fully signed mandates count in the ceiling", () => {
  const { validated, pending } = mandateCeilings([
    imported,
    { status: "signed", mandateData: { amountLimitCents: 100_000 } },
    { ...imported, amountLimitReviewStatus: "needs_review" },
    { status: "to_sign", mandateData: { amountLimitCents: 70_000 } },
    { ...imported, archivedAt: "2026-12-01" },
  ]);
  assert.deepEqual(validated.map((item) => item.ceilingCents), [500_000, 100_000]);
  assert.equal(pending.length, 2);
  assert.equal(describePot(reconcileDebours(empty), []).ceilingCents, null);
});
