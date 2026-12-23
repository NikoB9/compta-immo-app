import { allocatedRows } from "./allocations.js";

/**
 * @typedef {{ incomeCents: number, expenseCents: number, balanceCents: number }} Balance
 * @typedef {{
 *   entryType: "income" | "expense", amountCents: number, administrativeAmountCents?: number,
 *   reviewStatus: string, categoryCode?: string | null, categoryLabel?: string | null, buildingRef?: string | null,
 *   allocations?: import("./allocations.js").Allocation[] | null,
 * }} TotalEntry
 */

/**
 * Sums the entries of one year. Excluded entries never count. A split entry counts once in the year totals and each of
 * its parts in its own category. Nothing here says what is tax deductible.
 *
 * @param {TotalEntry[]} entries
 */
export function summarizeYear(entries) {
  const counted = entries.filter((entry) => entry.reviewStatus !== "excluded");
  const categories = new Map();
  for (const entry of allocatedRows(counted)) {
    const key = `${entry.entryType}|${entry.categoryCode ?? ""}`;
    const group = categories.get(key) ?? {
      entryType: entry.entryType, code: entry.categoryCode ?? null, label: entry.categoryLabel ?? entry.categoryCode ?? null,
      totalCents: 0, administrativeCents: 0, count: 0,
    };
    group.totalCents += entry.amountCents;
    group.administrativeCents += administrative(entry);
    group.count += 1;
    categories.set(key, group);
  }
  const buildingRefs = [...new Set(counted.map((entry) => entry.buildingRef ?? null))];
  return {
    total: balance(counted, (entry) => entry.amountCents),
    administrative: balance(counted, administrative),
    byCategory: [...categories.values()].sort((left, right) => right.entryType.localeCompare(left.entryType)
      || right.totalCents - left.totalCents || String(left.label).localeCompare(String(right.label), "fr")),
    byProperty: buildingRefs.map((buildingRef) => ({
      buildingRef, ...balance(counted.filter((entry) => (entry.buildingRef ?? null) === buildingRef), (entry) => entry.amountCents),
    })),
    toReviewCount: counted.filter((entry) => entry.reviewStatus !== "confirmed").length,
    excludedCount: entries.length - counted.length,
  };
}

/** @param {TotalEntry} entry */
function administrative(entry) {
  return entry.administrativeAmountCents ?? entry.amountCents;
}

/** @param {TotalEntry[]} entries @param {(entry: TotalEntry) => number} amount @returns {Balance} */
function balance(entries, amount) {
  const sum = (/** @type {TotalEntry["entryType"]} */ type) => entries.filter((entry) => entry.entryType === type)
    .reduce((total, entry) => total + amount(entry), 0);
  const incomeCents = sum("income");
  const expenseCents = sum("expense");
  return { incomeCents, expenseCents, balanceCents: incomeCents - expenseCents };
}
