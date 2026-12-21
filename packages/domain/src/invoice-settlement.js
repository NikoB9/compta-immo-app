/**
 * @typedef {"owner" | "mandatary" | "other"} Party
 * @typedef {{ movementType: string, invoiceId: string | null, amountCents: number, paidBy?: Party | null, receivedBy?: Party | null }} SettlementMovement
 * @typedef {{ remainingCents: number, netPaidCents: number, mandataryNetCents: number, toReimburseCents: number }} InvoiceSettlement
 */

/**
 * Where each invoice stands: what is left to pay, what was paid net of supplier refunds,
 * and what the owner still has to give back to the mandatary for it.
 * A reimbursement counts against an invoice only when it is linked to it. A missing payer or recipient is the mandatary, as in `reconcileDebours`.
 *
 * @param {{ id: string, totalCents: number }[]} invoices
 * @param {SettlementMovement[]} movements
 * @returns {Map<string, InvoiceSettlement>}
 */
export function invoiceSettlements(invoices, movements) {
  /** @type {Map<string, { paid: number, refunded: number, mandatary: number, reimbursed: number }>} */
  const sums = new Map();
  for (const movement of movements) {
    if (!movement.invoiceId) continue;
    const sum = sums.get(movement.invoiceId) ?? { paid: 0, refunded: 0, mandatary: 0, reimbursed: 0 };
    if (movement.movementType === "supplier_payment") {
      sum.paid += movement.amountCents;
      if ((movement.paidBy ?? "mandatary") === "mandatary") sum.mandatary += movement.amountCents;
    } else if (movement.movementType === "supplier_refund") {
      sum.refunded += movement.amountCents;
      if ((movement.receivedBy ?? "mandatary") === "mandatary") sum.mandatary -= movement.amountCents;
    } else if (movement.movementType === "reimbursement") {
      sum.reimbursed += movement.amountCents;
    }
    sums.set(movement.invoiceId, sum);
  }
  /** @type {Map<string, InvoiceSettlement>} */
  const settlements = new Map();
  for (const invoice of invoices) {
    const { paid, refunded, mandatary, reimbursed } = sums.get(invoice.id) ?? { paid: 0, refunded: 0, mandatary: 0, reimbursed: 0 };
    const mandataryNetCents = Math.max(0, mandatary);
    settlements.set(invoice.id, {
      remainingCents: Math.max(0, invoice.totalCents - paid),
      netPaidCents: Math.max(0, paid - refunded),
      mandataryNetCents,
      toReimburseCents: Math.max(0, mandataryNetCents - reimbursed),
    });
  }
  return settlements;
}
