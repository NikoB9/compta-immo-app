/**
 * Validated means that a person confirmed the ceiling of an imported mandate, or that both parties signed.
 *
 * @template {{ status?: string, imported?: boolean, archivedAt?: string | null, amountLimitCents?: number | null,
 *   amountLimitReviewStatus?: string | null, mandateData?: { amountLimitCents: number | null } | null }} Mandate
 * @param {Mandate[]} mandates
 */
export function mandateCeilings(mandates) {
  const active = mandates.filter((mandate) => !mandate.archivedAt)
    .map((mandate) => ({ mandate, ceilingCents: mandate.mandateData?.amountLimitCents ?? mandate.amountLimitCents ?? null }));
  const isValidated = (/** @type {typeof active[number]} */ { mandate, ceilingCents }) => ceilingCents !== null
    && (mandate.imported || mandate.status === "imported" ? mandate.amountLimitReviewStatus === "confirmed" : mandate.status === "signed");
  return { validated: active.filter(isValidated), pending: active.filter((item) => !isValidated(item)) };
}

/**
 * Compares what the mandatary spent with the validated ceiling and with the money already received.
 *
 * @param {{ supplierPaymentsFromMandataryCents: number, supplierRefundsReceivedByMandataryCents: number, ownerOwesMandataryCents: number }} summary
 * @param {{ ceilingCents: number | null }[]} validatedMandates
 */
export function describePot(summary, validatedMandates) {
  const usedCents = Math.max(0, summary.supplierPaymentsFromMandataryCents - summary.supplierRefundsReceivedByMandataryCents);
  const toReimburseCents = Math.min(usedCents, summary.ownerOwesMandataryCents);
  const ceilingCents = validatedMandates.length
    ? validatedMandates.reduce((total, mandate) => total + (mandate.ceilingCents ?? 0), 0)
    : null;
  return {
    ceilingCents,
    usedCents,
    toReimburseCents,
    settledCents: usedCents - toReimburseCents,
    availableCents: ceilingCents === null ? null : Math.max(0, ceilingCents - usedCents),
    exceededCents: ceilingCents === null ? 0 : Math.max(0, usedCents - ceilingCents),
  };
}
