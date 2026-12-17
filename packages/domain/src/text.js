/**
 * Lowercase words without accents or punctuation, separated by single spaces.
 * `searchableSql` in the web server applies the same steps in PostgreSQL, so both sides must change together.
 *
 * @param {string} value
 * @returns {string}
 */
export function foldText(value) {
  return value.normalize("NFKD").replace(/[\u0300-\u036f]/gu, "").replace(/[Œœ]/gu, "oe").replace(/[Ææ]/gu, "ae")
    .toLowerCase().replace(/[^a-z0-9]+/gu, " ").trim();
}

/** @param {string} isoDate @returns {string} 2026-03-01 becomes 01/03/2026 */
export function frenchDate(isoDate) {
  const match = /^(\d{4})-(\d{2})-(\d{2})/u.exec(isoDate);
  return match ? `${match[3]}/${match[2]}/${match[1]}` : isoDate;
}
