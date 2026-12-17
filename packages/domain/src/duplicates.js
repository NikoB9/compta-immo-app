import { foldText } from "./text.js";

/** A bank statement often dates a payment a few days after the person did. */
export const SAME_EXPENSE_DAYS = 5;

/**
 * The same file wins over the same supplier, number and total. Without a number, two invoices
 * of the same amount may both be real, so nothing is reported.
 *
 * @template {{ supplierName: string, invoiceNumber: string | null, totalCents: number, sha256: string | null }} Invoice
 * @param {{ supplierName: string, invoiceNumber: string | null, totalCents: number, sha256: string | null }} candidate
 * @param {Invoice[]} existing
 * @returns {{ reason: "file" | "reference", invoice: Invoice } | null}
 */
export function findDuplicateInvoice(candidate, existing) {
  const sameFile = candidate.sha256 ? existing.find((invoice) => invoice.sha256 === candidate.sha256) : undefined;
  if (sameFile) return { reason: "file", invoice: sameFile };
  const key = referenceKey(candidate);
  const sameReference = key ? existing.find((invoice) => referenceKey(invoice) === key) : undefined;
  return sameReference ? { reason: "reference", invoice: sameReference } : null;
}

/**
 * @template {{ occurredOn: string, amountCents: number }} Expense
 * @param {{ paidOn: string, amountCents: number }} payment
 * @param {Expense[]} expenses typed or imported expenses of the same property
 * @returns {Expense | null} the closest one in time
 */
export function findMatchingExpense(payment, expenses) {
  const distance = (/** @type {Expense} */ expense) => Math.abs(Date.parse(expense.occurredOn) - Date.parse(payment.paidOn)) / 86_400_000;
  return expenses
    .filter((expense) => expense.amountCents === payment.amountCents && distance(expense) <= SAME_EXPENSE_DAYS)
    .sort((left, right) => distance(left) - distance(right))[0] ?? null;
}

/** @param {{ supplierName: string, invoiceNumber: string | null, totalCents: number }} invoice */
function referenceKey({ supplierName, invoiceNumber, totalCents }) {
  const number = foldText(invoiceNumber ?? "").replaceAll(" ", "");
  return number ? `${foldText(supplierName).replaceAll(" ", "")}|${number}|${totalCents}` : null;
}
