import assert from "node:assert/strict";
import test from "node:test";
import { findDuplicateInvoice, findMatchingExpense } from "../src/duplicates.js";

const stored = { id: "stored", supplierName: "Électricité Petit", invoiceNumber: "F-2026/001", totalCents: 10907, sha256: "aaa" };

test("the same file is a duplicate whatever was typed", () => {
  const found = findDuplicateInvoice({ supplierName: "Autre", invoiceNumber: null, totalCents: 1, sha256: "aaa" }, [stored]);
  assert.deepEqual(found, { reason: "file", invoice: stored });
});

test("the same supplier, number and total is a duplicate despite case, accents and punctuation", () => {
  const candidate = { supplierName: "ELECTRICITE  petit", invoiceNumber: "f 2026 001", totalCents: 10907, sha256: "bbb" };
  assert.equal(findDuplicateInvoice(candidate, [stored])?.reason, "reference");
  assert.equal(findDuplicateInvoice({ ...candidate, totalCents: 10908 }, [stored]), null);
  assert.equal(findDuplicateInvoice({ ...candidate, invoiceNumber: "F-2026/002" }, [stored]), null);
  assert.equal(findDuplicateInvoice({ ...candidate, supplierName: "Plomberie Durand" }, [stored]), null);
});

test("two invoices without a number are never compared by reference", () => {
  const unnumbered = { ...stored, invoiceNumber: null };
  assert.equal(findDuplicateInvoice({ ...unnumbered, sha256: "bbb" }, [unnumbered]), null);
  assert.equal(findDuplicateInvoice({ ...unnumbered, invoiceNumber: " - ", sha256: null }, [{ ...unnumbered, sha256: null }]), null);
});

test("a payment matches the closest expense of the same amount within five days", () => {
  const expense = (id, occurredOn, amountCents = 5000) => ({ id, occurredOn, amountCents });
  const payment = { paidOn: "2026-03-02", amountCents: 5000 };
  assert.equal(findMatchingExpense(payment, [expense("far", "2026-02-25"), expense("near", "2026-03-04")])?.id, "near");
  assert.equal(findMatchingExpense(payment, [expense("limit", "2026-03-07")])?.id, "limit");
  assert.equal(findMatchingExpense(payment, [expense("late", "2026-03-08"), expense("other", "2026-03-02", 5001)]), null);
});
