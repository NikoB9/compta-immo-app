import "server-only";

import type { parseSearchQuery } from "../../../../packages/domain/src/search.js";

/** `foldText` of the domain package, in PostgreSQL. A space comes first, so « % mot » finds the start of any word. */
export function foldSql(expression: string) {
  const withoutMarks = `regexp_replace(normalize(${expression}, NFKD), '[\\u0300-\\u036f]', '', 'g')`;
  const withoutLigatures = `replace(replace(replace(replace(${withoutMarks}, 'Œ', 'oe'), 'œ', 'oe'), 'Æ', 'ae'), 'æ', 'ae')`;
  return `' ' || regexp_replace(lower(${withoutLigatures}), '[^a-z0-9]+', ' ', 'g')`;
}

/**
 * One SQL condition that requires every term of the query. Values go to `params`, never into the text.
 *
 * @param folded column holding the folded text of the record
 * @param amountMatches builds the condition on an amount, given its placeholder
 */
export function termsSql(terms: ReturnType<typeof parseSearchQuery>, params: unknown[], folded: string, amountMatches: (placeholder: string) => string) {
  const bind = (value: unknown) => `$${params.push(value)}`;
  return terms.map(({ words, amountCents }) => {
    const wordsMatch = `${folded} LIKE ALL (${bind(words.map((word) => `% ${word}%`))}::text[])`;
    return amountCents === null ? wordsMatch : `(${wordsMatch} OR ${amountMatches(`${bind(amountCents)}::bigint`)})`;
  }).join(" AND ") || "true";
}
