/**
 * @typedef {"before_tax" | "after_tax" | "unknown"} AmountBasis
 * @typedef {{ quantity: string | null, unit: string | null, unitPriceCents: number | null, amountBasis: AmountBasis, taxRateBasisPoints: number | null, taxAmountCents: number | null }} LineDetails
 */

/**
 * Keeps the usable details of a line that was read by a machine. They are optional: a value
 * that makes no sense is left blank for the person who checks the line.
 * @param {Record<string, unknown>} line
 * @returns {LineDetails}
 */
export function readLineDetails(line) {
  const quantity = numberOf(line.quantity);
  const printed = quantity !== null && quantity < 1e12 ? quantity.toFixed(6).replace(/\.?0+$/, "") : "";
  const unit = typeof line.unit === "string" && !line.unit.includes("\0") ? line.unit.trim().slice(0, 50) : "";
  const rate = wholeNumberOf(line.taxRateBasisPoints);
  return {
    quantity: Number(printed) > 0 ? printed : null,
    unit: unit || null,
    unitPriceCents: wholeNumberOf(line.unitPriceCents),
    amountBasis: line.amountBasis === "before_tax" || line.amountBasis === "after_tax" ? line.amountBasis : "unknown",
    taxRateBasisPoints: rate !== null && rate <= 10_000 ? rate : null,
    taxAmountCents: wholeNumberOf(line.taxAmountCents),
  };
}

/** @param {unknown} value @returns {number | null} */
function numberOf(value) {
  const number = typeof value === "string" && value.trim() ? Number(value.trim().replace(",", ".")) : value;
  return typeof number === "number" && Number.isFinite(number) && number >= 0 ? number : null;
}

/** @param {unknown} value @returns {number | null} */
function wholeNumberOf(value) {
  const number = numberOf(value);
  return number !== null && Number.isSafeInteger(Math.round(number)) ? Math.round(number) : null;
}

/**
 * True when quantity × unit price is not the line total. A discount explains it, so does a misread value.
 * @param {{ quantity: string | null, unitPriceCents: number | null, lineTotalCents: number | null }} line
 */
export function lineAmountsDiffer({ quantity, unitPriceCents, lineTotalCents }) {
  if (quantity === null || unitPriceCents === null || lineTotalCents === null) return false;
  // The printed unit price may be rounded by half a cent for each unit.
  return Math.abs(Number(quantity) * unitPriceCents - lineTotalCents) > Math.max(1, Number(quantity) / 2);
}

/**
 * Total including tax of the lines, or null when a line does not say enough to compute it.
 * @param {Array<{ lineTotalCents: number | null, amountBasis: AmountBasis, taxRateBasisPoints: number | null, reviewStatus?: string }>} lines
 * @returns {number | null}
 */
export function linesTotalWithTax(lines) {
  /** @type {Map<number, number>} */
  const beforeTax = new Map();
  let total = 0, counted = 0;
  for (const line of lines) {
    if (line.reviewStatus === "excluded") continue;
    if (line.lineTotalCents === null) return null;
    counted += 1;
    if (line.amountBasis === "after_tax") total += line.lineTotalCents;
    else if (line.amountBasis === "before_tax" && line.taxRateBasisPoints !== null) {
      beforeTax.set(line.taxRateBasisPoints, (beforeTax.get(line.taxRateBasisPoints) ?? 0) + line.lineTotalCents);
    } else return null;
  }
  // An invoice rounds its tax once for each rate.
  for (const [rate, amount] of beforeTax) total += Math.round(amount * (10_000 + rate) / 10_000);
  return counted ? total : null;
}
