import { formatEuroCents } from "./money.js";

/** At most this many parts for one entry. */
export const MAX_ALLOCATIONS = 20;

/**
 * @typedef {{ categoryCode: string, categoryLabel?: string | null, amountCents: number }} Allocation
 */

/**
 * What is left to share out of the paid amount. Negative when the parts go beyond it.
 *
 * @param {number} totalCents
 * @param {Array<{ amountCents: number }>} parts
 */
export function unallocatedCents(totalCents, parts) {
  return parts.reduce((left, part) => left - part.amountCents, totalCents);
}

/**
 * Why these parts cannot split the amount, or null when they can: two parts or more, each with a category used once
 * and a positive amount in cents, adding up exactly to the total. Nothing is rounded.
 *
 * @param {number} totalCents
 * @param {Array<{ categoryCode?: string | null, amountCents?: unknown }>} parts
 * @returns {string | null}
 */
export function allocationProblem(totalCents, parts) {
  if (!Array.isArray(parts) || parts.length < 2) return "Répartissez le montant sur au moins deux rubriques.";
  if (parts.length > MAX_ALLOCATIONS) return `Répartissez le montant sur ${MAX_ALLOCATIONS} rubriques au plus.`;
  if (parts.some((part) => typeof part.categoryCode !== "string" || !part.categoryCode)) return "Choisissez la rubrique de chaque part.";
  if (new Set(parts.map((part) => part.categoryCode)).size !== parts.length) return "Chaque rubrique ne peut apparaître qu’une fois. Additionnez ses parts.";
  if (parts.some((part) => !Number.isSafeInteger(part.amountCents) || /** @type {number} */ (part.amountCents) <= 0)) return "Chaque part doit avoir un montant positif.";
  const left = unallocatedCents(totalCents, /** @type {Array<{ amountCents: number }>} */ (parts));
  if (left > 0) return `Il reste ${formatEuroCents(left)} à répartir.`;
  if (left < 0) return `Les parts dépassent le montant de ${formatEuroCents(-left)}.`;
  return null;
}

/**
 * The rows a split entry stands for, one per category, for category totals and exports. Each row keeps the entry,
 * with the amount and the category of its part, and an identifier ending with « #n ». An entry without parts is kept as it is.
 *
 * @template {{ id?: string, amountCents: number, categoryCode?: string | null, categoryLabel?: string | null, allocations?: Allocation[] | null }} T
 * @param {T[]} entries
 * @returns {T[]}
 */
export function allocatedRows(entries) {
  return entries.flatMap((entry) => entry.allocations?.length ? entry.allocations.map((part, index) => ({
    ...entry, id: entry.id === undefined ? undefined : `${entry.id}#${index + 1}`,
    amountCents: part.amountCents, administrativeAmountCents: part.amountCents, internalOnlyCents: 0,
    categoryCode: part.categoryCode, categoryLabel: part.categoryLabel ?? part.categoryCode, allocations: null,
  })) : [entry]);
}
