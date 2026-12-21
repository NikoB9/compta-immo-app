/**
 * @typedef {"owner" | "mandatary" | "other"} Party
 * @typedef {{ movementType: string, invoiceId: string | null, amountCents: number, paidBy?: Party | null, receivedBy?: Party | null }} SettlementMovement
 */

/**
 * Where each invoice stands: what is left to pay, what was paid net of supplier refunds,
 * and what the owner still has to give back to the mandatary for it.
 * A reimbursement counts against an invoice only when it is linked to it. A missing payer or recipient is the mandatary, as in `reconcileDebours`.
 *
 * @param {{ id: string, totalCents: number }[]} invoices
 * @param {SettlementMovement[]} movements
 */
export function invoiceSettlements(invoices, movements) {
  /** @type {Map<string, { remainingCents: number, netPaidCents: number, mandataryNetCents: number, toReimburseCents: number }>} */
  const settlements = new Map();
  for (const invoice of invoices) {
    let paid = 0;
    let refunded = 0;
    let mandatary = 0;
    let reimbursed = 0;
    for (const movement of movements) {
      if (movement.invoiceId !== invoice.id) continue;
      if (movement.movementType === "supplier_payment") {
        paid += movement.amountCents;
        if ((movement.paidBy ?? "mandatary") === "mandatary") mandatary += movement.amountCents;
      } else if (movement.movementType === "supplier_refund") {
        refunded += movement.amountCents;
        if ((movement.receivedBy ?? "mandatary") === "mandatary") mandatary -= movement.amountCents;
      } else if (movement.movementType === "reimbursement") {
        reimbursed += movement.amountCents;
      }
    }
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
