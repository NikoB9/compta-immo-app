/**
 * Validated means that a person confirmed the ceiling of an imported mandate, or that both parties signed.
 *
 * @template {{ status?: string, imported?: boolean, archivedAt?: string | null, amountLimitCents?: number | null,
 *   amountLimitReviewStatus?: string | null, mandateData?: { amountLimitCents: number | null, effectiveOn?: string, expiresOn?: string } | null }} Mandate
 * @param {Mandate[]} mandates
 * @param {string} today ISO date
 */
export function mandateCeilings(mandates, today) {
  const active = mandates.filter((mandate) => !mandate.archivedAt)
    .map((mandate) => {
      const { effectiveOn = "", expiresOn = "" } = mandate.mandateData ?? {};
      return {
        mandate, effectiveOn, expiresOn,
        ceilingCents: mandate.mandateData?.amountLimitCents ?? mandate.amountLimitCents ?? null,
        // An imported PDF has no dates in the app, so it stays usable until it is archived.
        inForce: effectiveOn <= today && (!expiresOn || expiresOn >= today),
      };
    });
  const isValidated = (/** @type {typeof active[number]} */ { mandate, ceilingCents }) => ceilingCents !== null
    && (mandate.imported || mandate.status === "imported" ? mandate.amountLimitReviewStatus === "confirmed" : mandate.status === "signed");
  return { validated: active.filter(isValidated), pending: active.filter((item) => !isValidated(item)) };
}

/**
 * Compares what the mandatary spent with the validated ceiling and with the money already received.
 * A mandate that is not in force still covers its past spending, but what it has left cannot be spent.
 *
 * @param {{ mandatarySpendingCents: number, ownerOwesMandataryCents: number }} summary
 * @param {{ ceilingCents: number | null, inForce: boolean, effectiveOn: string }[]} validatedMandates
 * @param {{ occurredOn: string, amountCents: number, paidBy: string }[]} payments
 */
export function describePot(summary, validatedMandates, payments) {
  const usedCents = summary.mandatarySpendingCents;
  const toReimburseCents = Math.min(usedCents, summary.ownerOwesMandataryCents);
  const spending = { usedCents, toReimburseCents, settledCents: usedCents - toReimburseCents };
  if (!validatedMandates.length) return { ...spending, ceiling: null };

  const total = (/** @type {typeof validatedMandates} */ mandates) => mandates.reduce((sum, mandate) => sum + (mandate.ceilingCents ?? 0), 0);
  const inForce = validatedMandates.filter((mandate) => mandate.inForce);
  const since = inForce.map((mandate) => mandate.effectiveOn).sort()[0] ?? "";
  const usedSince = Math.min(usedCents, payments.filter((payment) => payment.paidBy === "mandatary" && payment.occurredOn >= since)
    .reduce((sum, payment) => sum + payment.amountCents, 0));
  const totalCents = total(validatedMandates);
  const leftCents = Math.max(0, totalCents - usedCents);
  const availableCents = Math.max(0, Math.min(leftCents, total(inForce) - usedSince));
  return {
    ...spending,
    ceiling: { totalCents, availableCents, notInForceCents: leftCents - availableCents, exceededCents: Math.max(0, usedCents - totalCents) },
  };
}
