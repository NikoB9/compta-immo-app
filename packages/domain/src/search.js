import { parseEuroToCents } from "./money.js";
import { foldText } from "./text.js";

const TERM = /\d{1,3}(?:[ \u00a0\u202f]\d{3})+(?:[.,]\d{1,2})?(?!\d)|\S+/gu;

/**
 * Splits a query into terms that must all match. A term matches when each of its words starts a word
 * of the record, or when it is an amount equal to one of the record.
 *
 * @param {string} query
 * @returns {Array<{ words: string[], amountCents: number | null }>}
 */
export function parseSearchQuery(query) {
  return (query.match(TERM) ?? [])
    .map((term) => ({ words: foldText(term).split(" ").filter(Boolean).map(withoutPlural), amountCents: amountOf(term) }))
    .filter((term) => term.words.length > 0);
}

/**
 * A short passage around the first match, with matching words between ⟦ and ⟧.
 *
 * @param {string} text
 * @param {Array<{ words: string[] }>} terms
 * @returns {string | null}
 */
export function searchExcerpt(text, terms) {
  const words = terms.flatMap((term) => term.words);
  const tokens = text.split(/\s+/u).filter(Boolean);
  const matches = tokens.map((token) => foldText(token).split(" ").some((part) => words.some((word) => part.startsWith(word))));
  const first = matches.indexOf(true);
  if (first < 0) return null;
  const start = Math.max(0, first - 8);
  const end = Math.min(tokens.length, start + 28);
  const passage = tokens.slice(start, end).map((token, index) => matches[start + index] ? `⟦${token}⟧` : token).join(" ");
  return `${start > 0 ? "… " : ""}${passage}${end < tokens.length ? " …" : ""}`;
}

/** « factures » must also find « facture ». @param {string} word */
function withoutPlural(word) {
  return /^[a-z]{3,}[sx]$/u.test(word) ? word.slice(0, -1) : word;
}

/** @param {string} term */
function amountOf(term) {
  if (!/\d/u.test(term)) return null;
  try { return parseEuroToCents(term); } catch { return null; }
}
