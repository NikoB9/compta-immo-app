import assert from "node:assert/strict";
import test from "node:test";
import { invoiceSettlements } from "../src/invoice-settlement.js";

const invoices = [{ id: "a", totalCents: 10_000 }, { id: "b", totalCents: 4_000 }];
const pay = (invoiceId, amountCents, paidBy = "mandatary") => ({ movementType: "supplier_payment", invoiceId, amountCents, paidBy });
const reimburse = (invoiceId, amountCents) => ({ movementType: "reimbursement", invoiceId, amountCents });
const refund = (invoiceId, amountCents, receivedBy = "mandatary") => ({ movementType: "supplier_refund", invoiceId, amountCents, receivedBy });

test("an unpaid invoice has its whole total to pay and nothing to reimburse", () => {
  assert.deepEqual(invoiceSettlements(invoices, []).get("a"), { remainingCents: 10_000, netPaidCents: 0, mandataryNetCents: 0, toReimburseCents: 0 });
});

test("only what the mandatary paid is owed back to him, less what was reimbursed for that invoice", () => {
  const settlements = invoiceSettlements(invoices, [pay("a", 6_000), pay("a", 4_000, "owner"), pay("b", 4_000), reimburse("b", 1_500), reimburse(null, 9_999)]);
  assert.deepEqual(settlements.get("a"), { remainingCents: 0, netPaidCents: 10_000, mandataryNetCents: 6_000, toReimburseCents: 6_000 });
  assert.deepEqual(settlements.get("b"), { remainingCents: 0, netPaidCents: 4_000, mandataryNetCents: 4_000, toReimburseCents: 2_500 });
});

test("a refund received by the mandatary lowers what he is owed, one received by the owner does not", () => {
  const settlements = invoiceSettlements(invoices, [pay("a", 10_000), refund("a", 2_000), refund("a", 1_000, "owner")]);
  assert.deepEqual(settlements.get("a"), { remainingCents: 0, netPaidCents: 7_000, mandataryNetCents: 8_000, toReimburseCents: 8_000 });
});

test("reimbursing more than the mandatary paid never leaves a negative amount", () => {
  assert.equal(invoiceSettlements(invoices, [pay("a", 1_000), reimburse("a", 3_000)]).get("a")?.toReimburseCents, 0);
});

test("an old payment or refund without a recorded party counts as the mandatary's, as in the pot", () => {
  const settlements = invoiceSettlements(invoices, [pay("a", 5_000, null), refund("a", 1_000, null)]);
  assert.equal(settlements.get("a")?.toReimburseCents, 4_000);
});
