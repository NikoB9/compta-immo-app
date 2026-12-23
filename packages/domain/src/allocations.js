import { formatEuroCents } from "./money.js";

/** At most this many parts for one entry. */
export const MAX_ALLOCATIONS = 20;

/** What a category code may hold in a part. Neither « : » nor « | », so that the parts fit in one cell of the backup. */
export const ALLOCATION_CATEGORY_CODE = /^[A-Za-z0-9_-]{1,80}$/u;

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
 * The parts of a split entry in one cell of the re-importable backup: `code:cents|code:cents`, in the order of the
 * split. An entry without parts gives an empty cell.
 *
 * @param {Array<{ categoryCode: string, amountCents: number }> | null | undefined} parts
 */
export function formatAllocationsCell(parts) {
  return (parts ?? []).map((part) => `${part.categoryCode}:${part.amountCents}`).join("|");
}

/**
 * Reads a cell written by `formatAllocationsCell`. An empty cell gives no parts, a malformed one null. Whether the
 * parts split the amount is for `allocationProblem` to say.
 *
 * @param {string} cell
 * @returns {Array<{ categoryCode: string, amountCents: number }> | null}
 */
export function parseAllocationsCell(cell) {
  if (cell === "") return [];
  const parts = cell.split("|").map((text) => {
    const match = /^([^:]+):(\d{1,16})$/u.exec(text);
    const amountCents = match ? Number(match[2]) : Number.NaN;
    return match && ALLOCATION_CATEGORY_CODE.test(match[1]) && Number.isSafeInteger(amountCents) ? { categoryCode: match[1], amountCents } : null;
  });
  return parts.every(Boolean) ? /** @type {Array<{ categoryCode: string, amountCents: number }>} */ (parts) : null;
}

/**
 * The rows a split entry stands for, one per category, for the category totals and the readable register. Each row
 * keeps the entry, with the amount and the category of its part, and an identifier ending with « #n ». An entry
 * without parts is kept as it is. The re-importable backup keeps a split entry on one row (`formatAllocationsCell`).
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
