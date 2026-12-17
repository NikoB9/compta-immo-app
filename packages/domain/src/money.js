const EURO_SUFFIX = /\s*€\s*$/u;
const GROUPED_INTEGER = /^\d{1,3}(?:[.,]\d{3})+$/u;
const PLAIN_INTEGER = /^\d+$/u;

/**
 * Parse a user-entered euro amount into integer cents.
 * Group separators are supported only when they form valid groups of three.
 * Ambiguous or over-precise values are rejected instead of rounded.
 *
 * @param {string} input
 * @returns {number}
 */
export function parseEuroToCents(input) {
  if (typeof input !== "string") {
    throw new TypeError("Saisissez le montant sous forme de texte.");
  }

  let value = input.trim().replace(EURO_SUFFIX, "");
  if (/[\s]/u.test(value)) {
    if (!/^\d{1,3}(?:[ \u00a0\u202f]\d{3})+(?:[.,]\d{1,2})?$/u.test(value)) {
      throw new TypeError("Les milliers du montant sont mal groupés. Exemple : 1 250,50.");
    }
    value = value.replace(/[ \u00a0\u202f]/gu, "");
  }

  if (!value || value.startsWith("-") || value.startsWith("+")) {
    throw new TypeError("Saisissez un montant positif en euros, par exemple 125,50.");
  }

  const separators = [...value.matchAll(/[.,]/gu)].map((match) => ({
    symbol: match[0],
    index: match.index,
  }));

  let whole;
  let fraction = "";

  if (separators.length === 0) {
    if (!PLAIN_INTEGER.test(value)) {
      throw new TypeError("Saisissez un montant en euros, par exemple 125,50.");
    }
    whole = value;
  } else if (new Set(separators.map(({ symbol }) => symbol)).size === 2) {
    const decimalSeparator = separators.at(-1)?.symbol;
    const groupSeparator = decimalSeparator === "," ? "." : ",";
    const decimalIndex = value.lastIndexOf(decimalSeparator);
    const groupedWhole = value.slice(0, decimalIndex);
    fraction = value.slice(decimalIndex + 1);

    if (!GROUPED_INTEGER.test(groupedWhole) || groupedWhole.includes(decimalSeparator)) {
      throw new TypeError("Les milliers du montant sont mal groupés. Exemple : 1 250,50.");
    }
    whole = groupedWhole.split(groupSeparator).join("");
  } else {
    const separator = separators[0]?.symbol;
    const count = separators.length;
    if (count > 1) {
      if (separators.some(({ symbol }) => symbol !== separator) || !GROUPED_INTEGER.test(value)) {
        throw new TypeError("Les milliers du montant sont mal groupés. Exemple : 1 250,50.");
      }
      whole = value.split(separator).join("");
    } else {
      const [integerPart, decimalPart] = value.split(separator);
      if (!integerPart || !PLAIN_INTEGER.test(integerPart)) {
        throw new TypeError("Saisissez un montant en euros, par exemple 125,50.");
      }
      whole = integerPart;
      fraction = decimalPart ?? "";
    }
  }

  if (!/^\d{1,2}$/u.test(fraction) && fraction !== "") {
    throw new TypeError("Le montant accepte deux décimales au maximum.");
  }
  if (fraction === "" && separators.length > 0) {
    throw new TypeError("Complétez les décimales du montant, par exemple 125,50.");
  }

  const cents = BigInt(whole) * 100n + BigInt((fraction + "00").slice(0, 2));
  if (cents > BigInt(Number.MAX_SAFE_INTEGER)) {
    throw new RangeError("Ce montant est trop grand.");
  }
  return Number(cents);
}

/**
 * @param {number} cents
 * @returns {string}
 */
export function formatEuroCents(cents) {
  if (!Number.isSafeInteger(cents)) {
    throw new TypeError("Montant en centimes invalide.");
  }

  const absoluteCents = BigInt(Math.abs(cents));
  const euros = absoluteCents / 100n;
  const remainder = (absoluteCents % 100n).toString().padStart(2, "0");
  const groupedEuros = new Intl.NumberFormat("fr-FR", {
    maximumFractionDigits: 0,
  }).format(euros);
  const sign = cents < 0 ? "-" : "";
  return `${sign}${groupedEuros},${remainder}\u00a0€`;
}

/**
 * @param {unknown} value
 * @returns {number}
 */
export function safeIntegerCents(value) {
  const cents = typeof value === "string" && /^-?\d+$/.test(value) ? Number(value) : value;
  if (!Number.isSafeInteger(cents)) {
    throw new TypeError("Montant en centimes invalide.");
  }
  return cents;
}

/**
 * Parse a typed tax rate, with or without « % », into basis points. An empty field means "unknown".
 *
 * @param {string} input
 * @returns {number | null}
 */
export function parseTaxRate(input) {
  const value = input.replace(/\s*%\s*$/u, "").trim();
  if (!value) return null;
  const match = /^(\d{1,3})(?:[.,](\d{1,2}))?$/u.exec(value);
  const basisPoints = match ? Number(match[1]) * 100 + Number((match[2] ?? "").padEnd(2, "0")) : NaN;
  if (!(basisPoints <= 10_000)) throw new TypeError("Saisissez un taux de taxe entre 0 et 100, par exemple 20 ou 5,5 %.");
  return basisPoints;
}
