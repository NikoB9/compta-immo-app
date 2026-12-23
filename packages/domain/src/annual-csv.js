import { allocatedRows, allocationProblem, formatAllocationsCell, parseAllocationsCell } from "./allocations.js";
import { frenchDate } from "./text.js";

export const ANNUAL_LEDGER_CSV_VERSION = "ledger-v3";

const VERSION_1_COLUMNS = [
  "schema_version",
  "entry_id",
  "tax_year",
  "occurred_on",
  "entry_type",
  "description",
  "category_code",
  "amount_cents",
  "currency",
  "building_ref",
  "unit_ref",
  "document_ref",
  "review_status",
];

const VERSION_2_COLUMNS = [
  ...VERSION_1_COLUMNS.slice(0, 8),
  "administrative_amount_cents",
  "internal_only_cents",
  ...VERSION_1_COLUMNS.slice(8),
];

/** Version 3 adds the parts of a split entry, in one cell: `code:cents|code:cents`. */
export const ANNUAL_LEDGER_CSV_COLUMNS = [...VERSION_2_COLUMNS, "allocations"];

const COLUMNS_BY_VERSION = { 1: VERSION_1_COLUMNS, 2: VERSION_2_COLUMNS, 3: ANNUAL_LEDGER_CSV_COLUMNS };

const STATUSES = new Set(["draft", "needs_review", "confirmed", "excluded"]);
const ENTRY_TYPES = new Set(["income", "expense"]);

/**
 * Create a versioned, semicolon-delimited annual ledger CSV. This is a data
 * export, not a French tax-form export and contains no document bytes.
 *
 * @param {number} taxYear
 * @param {object[]} entries
 * @returns {string}
 */
export function serializeAnnualLedgerCsv(taxYear, entries) {
  // A split entry stays one row, with its parts in the last column, so that the backup imports back as the same entry.
  const selected = entriesOfYear(taxYear, entries);
  const rows = [ANNUAL_LEDGER_CSV_COLUMNS];

  for (const entry of selected) {
    rows.push([
      ANNUAL_LEDGER_CSV_VERSION,
      entry.id,
      String(entry.taxYear),
      entry.occurredOn,
      entry.entryType,
      entry.description,
      entry.categoryCode ?? "",
      String(entry.amountCents),
      String(entry.administrativeAmountCents ?? entry.amountCents),
      String(entry.internalOnlyCents ?? 0),
      entry.currency,
      entry.buildingRef ?? "",
      entry.unitRef ?? "",
      entry.documentRef ?? "",
      entry.reviewStatus ?? "needs_review",
      formatAllocationsCell(entry.allocations),
    ]);
  }

  return toCsv(rows);
}

const REVIEW_LABELS = { draft: "Brouillon", needs_review: "À vérifier", confirmed: "Vérifiée" };
const PAYER_LABELS = { owner: "Propriétaire", mandatary: "Mandataire", other: "Tiers" };

/**
 * A register to read in a French spreadsheet: dates and euros in French format, names instead of codes.
 * Excluded entries are left out, like in the totals. A split entry gives one row per part. This file cannot be imported
 * back: the re-importable backup is `serializeAnnualLedgerCsv`.
 *
 * @param {number} taxYear
 * @param {object[]} entries
 * @param {{ propertyName: (buildingRef: string) => string, documentUrl: (documentId: string) => string }} names
 * @returns {string}
 */
export function serializeReadableLedgerCsv(taxYear, entries, { propertyName, documentUrl }) {
  // One row per part of a split entry, so that each category sums right.
  const counted = allocatedRows(entriesOfYear(taxYear, entries).filter((entry) => entry.reviewStatus !== "excluded"));
  return toCsv([
    ["Date", "Type", "Bien", "Appartement", "Libellé", "Catégorie", "Recette (€)", "Dépense (€)", "Part administrative (€)", "Payé par", "Statut", "Pièces", "Lien de la première pièce"],
    ...counted.map((entry) => [
      frenchDate(entry.occurredOn),
      entry.entryType === "income" ? "Recette" : "Dépense",
      entry.buildingRef ? propertyName(entry.buildingRef) : "",
      entry.unitRef ?? "",
      entry.description,
      entry.categoryLabel ?? entry.categoryCode ?? "",
      entry.entryType === "income" ? plainEuros(entry.amountCents) : "",
      entry.entryType === "expense" ? plainEuros(entry.amountCents) : "",
      plainEuros(entry.administrativeAmountCents ?? entry.amountCents),
      PAYER_LABELS[entry.paidBy] ?? "",
      REVIEW_LABELS[entry.reviewStatus ?? "needs_review"],
      (entry.documents ?? []).map((file) => file.originalFilename).join(", "),
      entry.documents?.[0] ? documentUrl(entry.documents[0].id) : "",
    ]),
  ]);
}

/** No currency sign and no thousands separator, so a spreadsheet reads a number. @param {number} cents */
function plainEuros(cents) {
  return `${Math.floor(cents / 100)},${String(cents % 100).padStart(2, "0")}`;
}

/** @param {number} taxYear @param {object[]} entries */
function entriesOfYear(taxYear, entries) {
  validateYear(taxYear);
  if (!Array.isArray(entries)) throw new TypeError("Liste d’écritures invalide.");
  const selected = entries.filter((entry) => entry.taxYear === taxYear);
  selected.forEach(validateEntry);
  return selected.sort((left, right) => left.occurredOn.localeCompare(right.occurredOn) || left.id.localeCompare(right.id));
}

/** @param {unknown[][]} rows */
function toCsv(rows) {
  return `\ufeff${rows.map((row) => row.map(escapeCsvCell).join(";")).join("\r\n")}\r\n`;
}

/**
 * Parse an annual ledger CSV for staging and preview. Imported tax review
 * statuses are retained as provenance only: every staged record must be
 * reviewed again before it can be confirmed in the application.
 *
 * @param {string} input
 * @param {{ expectedTaxYear?: number }} [options]
 */
export function parseAnnualLedgerCsv(input, { expectedTaxYear } = {}) {
  if (typeof input !== "string") {
    throw new TypeError("Le contenu du fichier doit être du texte.");
  }
  if (expectedTaxYear !== undefined) validateYear(expectedTaxYear);

  const text = input.replace(/^\ufeff/u, "");
  const delimiter = detectDelimiter(text);
  let records;
  try {
    records = parseDelimitedText(text, delimiter);
  } catch (error) {
    return {
      delimiter,
      rows: [],
      errors: [{ row: 1, field: "csv", message: error.message }],
      canImport: false,
    };
  }

  const nonEmpty = records.filter((record) => !(record.length === 1 && record[0] === ""));
  if (nonEmpty.length === 0) {
    return {
      delimiter,
      rows: [],
      errors: [{ row: 1, field: "header", message: "Le fichier CSV est vide." }],
      canImport: false,
    };
  }

  const [header, ...data] = nonEmpty;
  const version = [3, 2, 1].find((candidate) => sameColumns(header, COLUMNS_BY_VERSION[candidate])) ?? null;
  if (version === null) {
    return {
      delimiter,
      rows: [],
      errors: [{ row: 1, field: "schema_version", message: "Ce fichier n’est pas une sauvegarde réimportable de Compta Immo. Ses colonnes ne correspondent pas." }],
      canImport: false,
    };
  }

  const rows = [];
  const errors = [];
  const seenIds = new Set();
  data.forEach((cells, index) => {
    const rowNumber = index + 2;
    const before = errors.length;
    const columns = COLUMNS_BY_VERSION[version];
    if (cells.length !== columns.length) {
      errors.push({
        row: rowNumber,
        field: "_row",
        message: `La ligne compte ${cells.length} colonnes au lieu de ${columns.length}.`,
      });
      return;
    }

    const values = Object.fromEntries(columns.map((column, cellIndex) => [
      column,
      restoreCell(cells[cellIndex]),
    ]));
    const addError = (field, message) => errors.push({ row: rowNumber, field, message });

    if (values.schema_version !== `ledger-v${version}`) {
      addError("schema_version", "Version de format inconnue.");
    }
    if (!values.entry_id || values.entry_id.length > 128) {
      addError("entry_id", "L’identifiant est obligatoire, avec 128 caractères au maximum.");
    } else if (seenIds.has(values.entry_id)) {
      addError("entry_id", "Cet identifiant apparaît deux fois dans le fichier.");
    } else {
      seenIds.add(values.entry_id);
    }

    const taxYear = parseYear(values.tax_year);
    if (taxYear === null) {
      addError("tax_year", "L’année doit être comprise entre 1900 et 2200.");
    } else if (expectedTaxYear !== undefined && taxYear !== expectedTaxYear) {
      addError("tax_year", `L’année de la ligne n’est pas l’année affichée, ${expectedTaxYear}.`);
    }

    if (!isIsoDate(values.occurred_on)) {
      addError("occurred_on", "La date doit exister et s’écrire AAAA-MM-JJ.");
    } else if (taxYear !== null && Number(values.occurred_on.slice(0, 4)) !== taxYear) {
      addError("occurred_on", "La date n’appartient pas à l’année de la ligne.");
    }
    if (!ENTRY_TYPES.has(values.entry_type)) {
      addError("entry_type", "Le type doit être income (recette) ou expense (dépense).");
    }
    if (!values.description.trim()) {
      addError("description", "Le libellé est obligatoire.");
    } else if (values.description.length > 2000) {
      addError("description", "Le libellé accepte 2000 caractères au maximum.");
    }
    if (values.category_code.length > 80) {
      addError("category_code", "Le code de catégorie accepte 80 caractères au maximum.");
    }

    const amountCents = parsePositiveCents(values.amount_cents);
    if (amountCents === null) {
      addError("amount_cents", "Le montant doit être un nombre entier de centimes, supérieur à zéro.");
    }
    if (values.currency !== "EUR") {
      addError("currency", "Seul l’euro (EUR) est accepté.");
    }
    const administrativeAmountCents = version === 1
      ? amountCents
      : parseNonNegativeCents(values.administrative_amount_cents);
    const internalOnlyCents = version === 1 ? 0 : parseNonNegativeCents(values.internal_only_cents);
    if (administrativeAmountCents === null) addError("administrative_amount_cents", "La part administrative doit être un nombre entier de centimes.");
    if (internalOnlyCents === null) addError("internal_only_cents", "La part interne doit être un nombre entier de centimes.");
    if (amountCents !== null && administrativeAmountCents !== null && internalOnlyCents !== null
      && administrativeAmountCents + internalOnlyCents !== amountCents) {
      addError("amount_cents", "Le total doit être égal à la part administrative plus la part interne.");
    }
    if (!STATUSES.has(values.review_status)) {
      addError("review_status", "Statut de revue inconnu.");
    }

    for (const field of ["building_ref", "unit_ref", "document_ref"]) {
      if (values[field].length > 200) {
        addError(field, "La référence accepte 200 caractères au maximum.");
      }
    }

    const allocations = version === 3 ? parseAllocationsCell(values.allocations) : [];
    if (allocations === null) {
      addError("allocations", "La répartition s’écrit rubrique:centimes, les parts séparées par « | ».");
    } else if (allocations.length) {
      const problem = amountCents === null ? null : allocationProblem(amountCents, allocations);
      if (problem) addError("allocations", problem);
      if (values.category_code) addError("category_code", "Une écriture répartie n’a pas de catégorie propre : laissez la colonne vide.");
      if (internalOnlyCents) addError("internal_only_cents", "Une écriture répartie ne peut pas avoir de frais internes.");
    }

    if (errors.length === before) {
      rows.push({
        id: values.entry_id,
        taxYear,
        occurredOn: values.occurred_on,
        entryType: values.entry_type,
        description: values.description,
        categoryCode: values.category_code || null,
        amountCents,
        administrativeAmountCents,
        internalOnlyCents,
        currency: values.currency,
        buildingRef: values.building_ref || null,
        unitRef: values.unit_ref || null,
        documentRef: values.document_ref || null,
        reviewStatus: "needs_review",
        sourceReviewStatus: values.review_status,
        allocations: allocations ?? [],
      });
    }
  });

  return { delimiter, rows, errors, canImport: errors.length === 0 };
}

/** @param {string} text @returns {string} */
function detectDelimiter(text) {
  let commas = 0;
  let semicolons = 0;
  let quoted = false;
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index];
    if (char === '"') {
      if (quoted && text[index + 1] === '"') {
        index += 1;
      } else {
        quoted = !quoted;
      }
    } else if (!quoted && (char === "\r" || char === "\n")) {
      break;
    } else if (!quoted && char === ",") {
      commas += 1;
    } else if (!quoted && char === ";") {
      semicolons += 1;
    }
  }
  return semicolons >= commas ? ";" : ",";
}

/** @param {string} text @param {string} delimiter @returns {string[][]} */
function parseDelimitedText(text, delimiter) {
  const records = [];
  let record = [];
  let cell = "";
  let inQuotes = false;
  let afterQuote = false;

  for (let index = 0; index < text.length; index += 1) {
    const char = text[index];
    if (inQuotes) {
      if (char === '"' && text[index + 1] === '"') {
        cell += '"';
        index += 1;
      } else if (char === '"') {
        inQuotes = false;
        afterQuote = true;
      } else if (char === "\r") {
        if (text[index + 1] === "\n") index += 1;
        cell += "\n";
      } else {
        cell += char;
      }
      continue;
    }

    if (afterQuote && char !== delimiter && char !== "\r" && char !== "\n") {
      throw new SyntaxError("Du texte suit un champ entre guillemets. Vérifiez les guillemets du fichier.");
    }
    if (char === delimiter) {
      record.push(cell);
      cell = "";
      afterQuote = false;
    } else if (char === '"') {
      if (cell !== "" || afterQuote) {
        throw new SyntaxError("Un guillemet se trouve au milieu d’un champ. Vérifiez les guillemets du fichier.");
      }
      inQuotes = true;
    } else if (char === "\r" || char === "\n") {
      if (char === "\r" && text[index + 1] === "\n") index += 1;
      record.push(cell);
      records.push(record);
      record = [];
      cell = "";
      afterQuote = false;
    } else {
      cell += char;
    }
  }

  if (inQuotes) {
    throw new SyntaxError("Un guillemet n’est pas refermé dans le fichier.");
  }
  if (cell !== "" || record.length > 0 || afterQuote) {
    record.push(cell);
    records.push(record);
  }
  return records;
}

// Quoting a cell does not prevent a spreadsheet from evaluating a formula. An apostrophe in front does.
// A text that already starts with apostrophes before a formula sign gets one more, so the import can always remove exactly one.
const FORMULA_LIKE = /^'*(?:[\s\u0000-\u001f\u007f]*[=+\-@＝＋－＠]|[\t\r\n])/u;

/** @param {unknown} cell */
function escapeCsvCell(cell) {
  const text = String(cell);
  const value = FORMULA_LIKE.test(text) ? `'${text}` : text;
  return /[;"\r\n]/u.test(value) ? `"${value.replaceAll('"', '""')}"` : value;
}

/** @param {string} cell */
function restoreCell(cell) {
  return cell.startsWith("'") && FORMULA_LIKE.test(cell) ? cell.slice(1) : cell;
}

/** @param {string[]} left @param {string[]} right */
function sameColumns(left, right) {
  return left.length === right.length && left.every((column, index) => column === right[index]);
}

/** @param {string} value */
function parseYear(value) {
  if (!/^\d{4}$/u.test(value)) return null;
  const year = Number(value);
  return year >= 1900 && year <= 2200 ? year : null;
}

/** @param {number} year */
function validateYear(year) {
  if (!Number.isInteger(year) || year < 1900 || year > 2200) {
    throw new RangeError("L’année doit être comprise entre 1900 et 2200.");
  }
}

/** @param {string} value */
function isIsoDate(value) {
  if (!/^\d{4}-\d{2}-\d{2}$/u.test(value)) return false;
  const date = new Date(`${value}T00:00:00.000Z`);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

/** @param {string} value */
function parsePositiveCents(value) {
  if (!/^\d+$/u.test(value)) return null;
  const cents = BigInt(value);
  return cents > 0n && cents <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(cents) : null;
}

/** @param {string} value */
function parseNonNegativeCents(value) {
  if (!/^\d+$/u.test(value)) return null;
  const cents = BigInt(value);
  return cents <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(cents) : null;
}

/** @param {object} entry */
function validateEntry(entry) {
  if (!entry || typeof entry.id !== "string" || entry.id.length === 0 || entry.id.length > 128) {
    throw new TypeError("Une écriture a un identifiant invalide.");
  }
  validateYear(entry.taxYear);
  if (!isIsoDate(entry.occurredOn)) {
    throw new TypeError("Une écriture a une date invalide.");
  }
  if (!ENTRY_TYPES.has(entry.entryType)) {
    throw new TypeError("Le type doit être income (recette) ou expense (dépense).");
  }
  if (typeof entry.description !== "string" || !entry.description.trim() || entry.description.length > 2000) {
    throw new TypeError("Une écriture a un libellé vide ou trop long.");
  }
  if (typeof entry.categoryCode !== "string" && entry.categoryCode !== undefined && entry.categoryCode !== null) {
    throw new TypeError("Une écriture a une catégorie invalide.");
  }
  if (!Number.isSafeInteger(entry.amountCents) || entry.amountCents <= 0) {
    throw new RangeError("Une écriture a un montant invalide.");
  }
  const administrativeAmountCents = entry.administrativeAmountCents ?? entry.amountCents;
  const internalOnlyCents = entry.internalOnlyCents ?? 0;
  if (!Number.isSafeInteger(administrativeAmountCents) || administrativeAmountCents < 0
    || !Number.isSafeInteger(internalOnlyCents) || internalOnlyCents < 0
    || administrativeAmountCents + internalOnlyCents !== entry.amountCents) {
    throw new RangeError("Le total d’une écriture ne correspond pas à ses parts administrative et interne.");
  }
  if (entry.currency !== "EUR") {
    throw new TypeError("Seul l’euro (EUR) est accepté.");
  }
  if (entry.reviewStatus !== undefined && !STATUSES.has(entry.reviewStatus)) {
    throw new TypeError("Statut de revue inconnu.");
  }
  for (const property of ["buildingRef", "unitRef", "documentRef"]) {
    const value = entry[property];
    if (value !== undefined && value !== null && (typeof value !== "string" || value.length > 200)) {
      throw new TypeError(`Référence ${property} invalide.`);
    }
  }
}
