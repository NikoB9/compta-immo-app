import "server-only";

import type { parseSearchQuery } from "../../../../packages/domain/src/search.js";

/**
 * One SQL condition that requires every term of the query. Values go to `params`, never into the text.
 *
 * @param folded column holding the record's text, from `app_private.fold_text`
 * @param amountMatches builds the condition on an amount, given its placeholder
 */
export function termsSql(terms: ReturnType<typeof parseSearchQuery>, params: unknown[], folded: string, amountMatches: (placeholder: string) => string) {
  const bind = (value: unknown) => `$${params.push(value)}`;
  return terms.map(({ words, amountCents }) => {
    const wordsMatch = `${folded} LIKE ALL (${bind(words.map((word) => `% ${word}%`))}::text[])`;
    return amountCents === null ? wordsMatch : `(${wordsMatch} OR ${amountMatches(`${bind(amountCents)}::bigint`)})`;
  }).join(" AND ") || "true";
}
