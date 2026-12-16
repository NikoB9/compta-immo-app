import { parseEuroToCents } from "./money.js";
import { readLineDetails } from "./invoice-lines.js";

/**
 * Reads supplier, number, date, total and lines out of recognised invoice text.
 * A field that cannot be identified stays empty: a blank is corrected by the
 * user, a plausible wrong value gets confirmed by mistake.
 *
 * @typedef {{ page: number, text: string, confidence: number | null, source: "native_pdf_text" | "local_ocr" | "litellm" }} Page
 */

/** Merchants recognised by name, or by SIREN when their logo is unreadable. */
const MERCHANTS = [
  { name: "Brico Dépôt", pattern: /\bbrico\s*depot\b/, siren: "451647903" },
  { name: "Leroy Merlin", pattern: /\bleroy[\s-]*merlin\b/, siren: "384560942" },
  { name: "Tecnomat", pattern: /\btecnomat\b/ },
  { name: "Bricoman", pattern: /\bbricoman\b/ },
  { name: "BigMat", pattern: /\bbigmat\b/ },
  { name: "Castorama", pattern: /\bcastorama\b/, siren: "451678973" },
  { name: "Point P", pattern: /\bpoint\s*\.?\s?p\b(?=.*\b(?:sas|materiaux)\b)/ },
  { name: "Amazon", pattern: /\bamazon\s+eu\b/, siren: "487773327" },
  { name: "Lidl", pattern: /\blidl\b/, siren: "343262622" },
  { name: "TotalEnergies", pattern: /\btotalenergies\b/, siren: "442395448" },
  { name: "EDF", pattern: /\belectricite de france\b/, siren: "552081317" },
  { name: "Engie", pattern: /\bengie\b/, siren: "542107651" },
  { name: "Veolia", pattern: /\bveolia\b/ },
  { name: "Suez", pattern: /\bsuez eau\b/ },
  { name: "Free", pattern: /\bfree(?:box)?\b.*\b(?:facture|abonnement)|\bfacture freebox\b/, siren: "421938861" },
  { name: "Orange", pattern: /\borange s\.?a\b/, siren: "380129866" },
  { name: "Action", pattern: /\b(?:nouveau solde app|app) action\b|\baction france\b/ },
];

const MONTHS = ["janv", "fevr", "mars", "avr", "mai", "juin", "juil", "aout", "sept", "oct", "nov", "dec"];
const MONTH_PATTERN = "janv(?:ier)?|fevr(?:ier)?|mars|avr(?:il)?|mai|juin|juil(?:let)?|aout|sept(?:embre)?|oct(?:obre)?|nov(?:embre)?|dec(?:embre)?";
const DATE_PATTERN = `(?:\\d{4}-\\d{2}-\\d{2}|\\d{1,2}[/.\\-]\\d{1,2}[/.\\-](?:\\d{4}|\\d{2})(?!\\d)|\\d{1,2}(?:er)?\\s+(?:${MONTH_PATTERN})\\.?\\s+\\d{4})`;
const AMOUNT = /(?<![\d.,])-?(?:\d{1,3}(?:[ .\u00a0\u202f]\d{3})+|\d+)[.,]\d{2}(?![\d]|[.,]\d)/gu;
const LEGAL_FORM = "(?:S\\.?A\\.?R\\.?L\\.?|S\\.?A\\.?S\\.?U?\\.?|S\\.?N\\.?C\\.?|E\\.?U\\.?R\\.?L\\.?|GmbH|Ltd|Limited|S\\.?R\\.?L\\.?)";
const HEADER_LINES = 12;
const PUBLIC_MAIL = /^(?:gmail|hotmail|outlook|orange|wanadoo|free|yahoo|laposte|sfr|icloud|live)$/;

/** @param {Page[]} pages */
export function extractInvoiceFields(pages) {
  const lines = pages.flatMap((page) => page.text.split(/\r?\n/)).map((raw) => raw.replace(/\t/g, "  ").replace(/\p{C}/gu, "").trim()).filter(Boolean);
  const plain = lines.map(fold);
  return {
    supplierName: findSupplier(lines, plain).slice(0, 300),
    invoiceNumber: findNumber(lines, plain).slice(0, 120),
    invoiceDate: findDate(plain),
    totalCents: findTotal(plain),
  };
}

/** Lower case without accents, keeping the length so that offsets match the original line. */
function fold(value) {
  return [...value].map((char) => {
    const base = char.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
    return base.length === char.length ? base : char;
  }).join("");
}

function findSupplier(lines, plain) {
  // "Vendu par" names the seller on a marketplace, whose own name is also printed.
  for (let index = 0; index < lines.length; index += 1) {
    const label = plain[index].match(/^(?:vendu par|sold\s*by)\s*:?\s*(?=\S)/);
    if (!label) continue;
    const seller = lines[index].slice(label[0].length).trim();
    return merchantIn(fold(seller)) ?? seller;
  }
  const text = plain.join("\n");
  const digits = text.replace(/(?<=\d)[ .\u00a0\u202f](?=\d)/g, "");
  const bySiren = MERCHANTS.find(({ siren }) => siren && digits.includes(siren));
  if (bySiren) return bySiren.name;
  // A shop can also be named because it supplied the material, on a row with a price. The issuer then wins.
  const company = legalName(lines);
  const shop = plain.slice(0, HEADER_LINES).findIndex((line) => merchantIn(line));
  if (shop >= 0 && !(company && company.index < shop && amountsIn(plain[shop]).length)) return merchantIn(plain[shop]);

  const issuer = text.match(/^(.{2,80}?) is raising this invoice\b/m) ?? text.match(/\.(.{2,80}?) is raising this invoice\b/);
  if (issuer) return original(lines, plain, issuer[1].replace(/^\d+\./, "").trim());

  if (company) return merchantIn(fold(company.name)) ?? company.name;
  const mentioned = merchantIn(text);
  if (mentioned) return mentioned;
  const site = text.match(/(?:[\w.+-]+@|www\.|https?:\/\/(?:www\.)?|^)([a-z0-9-]{3,60})\.(?:fr|com|eu|de|net)\b/m)?.[1];
  if (site && !PUBLIC_MAIL.test(site)) return site.replaceAll("-", " ").replace(/(^|\s)\p{L}/gu, (letter) => letter.toUpperCase());
  for (let index = 0; index < Math.min(lines.length, 12); index += 1) {
    if (/\badresse de (?:facturation|livraison)\b/.test(plain[index])) break; // The buyer follows.
    const company = lines[index].match(/^([\p{L}\d&' .-]{3,60}?)(?:,(?!\s*\d{5}\b)|\s+Adress[ée] à)/u)?.[1].trim();
    if (company && /\p{L}{3}/u.test(company) && !isHeading(fold(company)) && looksLikeAddress(plain[index] + " " + (plain[index + 1] ?? ""))
      && !/^\d/.test(company)) return company;
  }
  return "";
}

/** First company name printed next to its legal form. */
function legalName(lines) {
  for (let index = 0; index < lines.length; index += 1) {
    const before = lines[index].match(new RegExp(`^(\\p{Lu}[\\p{L}\\d&' .-]{1,60}?)\\s+${LEGAL_FORM}(?=\\s|,|$)`, "u"));
    const after = lines[index].match(new RegExp(`(?:^|\\s)${LEGAL_FORM}\\s+(\\p{Lu}[\\p{L}\\d&' -]{2,60})`, "u"));
    const name = (before?.[1] ?? after?.[1] ?? "").split(/\s+-\s+/)[0].trim();
    if (name && !/\b(?:capital|societe|siret|rcs)\b/.test(fold(name))) return { name, index };
  }
  return null;
}

function merchantIn(text) {
  return MERCHANTS.find(({ pattern }) => pattern.test(text))?.name ?? null;
}

function original(lines, plain, wanted) {
  const index = plain.findIndex((line) => line.includes(wanted));
  return index < 0 ? "" : lines[index].slice(plain[index].indexOf(wanted)).slice(0, wanted.length);
}

function looksLikeAddress(value) {
  return /\b\d{5}\b|\b(?:rue|avenue|boulevard|route|chemin|place|strasse|industriestrasse)\b/.test(value);
}

function isHeading(value) {
  return /^(?:facture|invoice|recu|devis|date|page|ticket|adresse|reference|mes references|original|duplicata|m\.|mme|mr|monsieur|madame)\b/.test(value);
}

function findNumber(lines, plain) {
  const value = "([a-z0-9](?:[a-z0-9._/-]|\\s-\\s(?=\\d)){2,39})";
  const patterns = [
    new RegExp(`\\bn(?:umero|[°ºo.]) (?:de |du |de la )?(?:facture|recu|piece)\\s*:?\\s*${value}`, "g"),
    new RegExp(`\\b(?:facture|invoice|recu)\\s*(?:n\\s*[°ºo.]|numero|no\\b|#)\\s*[:.#]*\\s*${value}`, "g"),
    new RegExp(`\\bbelegnummer\\s*:?\\s*${value}`, "g"),
    new RegExp(`^n[°º]\\s*${value}\\s+(?:du|date)\\b`, "g"),
    new RegExp(`^facture\\s+${value}$`, "g"),
    /^#([a-z0-9][a-z0-9-]{3,39})$/g,
    /^(?:facture|lecture)\s*:\s*([a-z0-9][a-z0-9-]{5,39})\b/g,
  ];
  for (const pattern of patterns) {
    for (let index = 0; index < plain.length; index += 1) {
      for (const match of plain[index].matchAll(pattern)) {
        if (!/\d/.test(match[1]) || new RegExp(`^${DATE_PATTERN}`).test(match[1])) continue;
        const start = match.index + match[0].indexOf(match[1]);
        return lines[index].slice(start, start + match[1].length).replace(/\s/g, "").replace(/[._/-]+$/, "");
      }
    }
  }
  const heading = plain.findIndex((line) => /^facture n[°ºo.]$/.test(line));
  const next = heading < 0 ? "" : lines[heading + 1] ?? "";
  if (/^(?=.*\d)[A-Z0-9][A-Z0-9-]{3,39}$/i.test(next)) return next;
  return boxedRow(plain)?.number ?? "";
}

/** Boxed header: labels on one row, then "date )( number )( customer" on one of the next rows. */
function boxedRow(plain) {
  const heading = plain.findIndex((line) => /^\W*facture\b/.test(line));
  if (heading < 0) return null;
  for (const line of plain.slice(heading + 1, heading + 6)) {
    const match = line.match(/^\W*(\S+)[\s)(_|]+(\d{4,12})[\s)(_|]+\d{4,}/);
    if (match && /[()|]/.test(line)) return { date: normalizeDate(match[1]), number: match[2] };
  }
  return null;
}

function findDate(plain) {
  const labelled = [
    `\\bdate (?:de |d'|de la )?(?:facture|facturation|emission|recepisse)(?:/date de la livraison)?\\s*:?\\s*(${DATE_PATTERN})`,
    `\\bdate d['’]emission\\s*:?\\s*(${DATE_PATTERN})`,
    `\\b(?:invoice|receipt)\\s*date\\s*:?\\s*(${DATE_PATTERN})`,
    `\\bbelegdatum\\s*:?\\s*(${DATE_PATTERN})`,
    `\\bfacture\\b.{0,40}?\\bdu\\s+(${DATE_PATTERN})`,
    `^n[°º]\\s*[a-z0-9-]+\\s+du\\s+(${DATE_PATTERN})`,
    `(?:^|\\s)date\\s*:\\s*(${DATE_PATTERN})`,
    `\\brealisee le\\s+(${DATE_PATTERN})`,
    `\\bdocument cree le\\s+(${DATE_PATTERN})`,
  ];
  for (const source of labelled) {
    const pattern = new RegExp(source);
    for (const line of plain) {
      const date = normalizeDate(line.match(pattern)?.[1] ?? "");
      if (date) return date;
    }
  }
  const boxed = boxedRow(plain)?.date;
  if (boxed) return boxed;
  // Without a label, only a date alone in the header, or a receipt timestamp, is safe.
  for (const line of plain.slice(0, 15)) {
    const date = normalizeDate(line.match(new RegExp(`^(${DATE_PATTERN})(?:$|\\s+\\d{1,2}:\\d{2})`))?.[1] ?? "");
    if (date) return date;
  }
  return "";
}

function normalizeDate(value) {
  const iso = value.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  const numeric = value.match(/^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4}|\d{2})$/);
  const written = value.match(new RegExp(`^(\\d{1,2})(?:er)?\\s+(${MONTH_PATTERN})\\.?\\s+(\\d{4})$`));
  let parts;
  if (iso) parts = [iso[1], iso[2], iso[3]];
  else if (numeric) parts = [numeric[3].length === 2 ? `20${numeric[3]}` : numeric[3], numeric[2], numeric[1]];
  else if (written) parts = [written[3], String(MONTHS.findIndex((month) => written[2].startsWith(month)) + 1), written[1]];
  else return "";
  const result = `${parts[0]}-${parts[1].padStart(2, "0")}-${parts[2].padStart(2, "0")}`;
  const date = new Date(`${result}T00:00:00.000Z`);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === result ? result : "";
}

/** Most explicit wording first. Tesseract often reads TTC as TIC. */
const AMOUNT_DUE = /\bnet a (?:payer|regler)\b|\b(?:total|somme|montant)\s*a (?:payer|regler)\b|\btotal\s*payable\b/;
const BARE_TOTAL = /^total\b(?!.*\b(?:ht|tva|hors|eco)\b)|\btotal\s+-?\d[\d .]*[.,]\d{2}\s*(?:eur|€)/;
const TOTAL_LABELS = [
  AMOUNT_DUE,
  /\b(?:montant )?total(?: eur)?\s*\(?\s*(?:ttc|tic)\b/,
  /\b(?:montant )?total en (?:ttc|euros?)\b|\bgran[dt] total\b|\breceipt\s*total\b|\bgesamtwert\b|\bfacture total\b|\btotal forfaitaire\b|\btotal\s*regle\b/,
  /\bmontant preleve\b/,
  BARE_TOTAL,
];
const NOT_A_TOTAL = /\b(?:sans remise|remises?|acompte|eco-?part\w*|sous-total|hors taxes?|hors tva|restant|escompte)\b/;

function findTotal(plain) {
  const amounts = plain.map(amountsIn);
  // With a deposit, the amount due is only the remaining part of the invoice.
  const deposit = plain.some((line) => /\b(?:acomptes?|deja (?:regle|paye|verse))\b/.test(line) && amountsIn(line).some((value) => value !== 0));
  const labels = deposit ? [...TOTAL_LABELS.filter((label) => label !== AMOUNT_DUE), AMOUNT_DUE] : TOTAL_LABELS;
  for (const label of labels) {
    const found = [], headed = [];
    for (let index = 0; index < plain.length; index += 1) {
      const match = plain[index].match(label);
      if (!match || NOT_A_TOTAL.test(plain[index])) continue;
      const after = amountsIn(plain[index].slice(match.index));
      // A label can head a column whose amount is on the next row. Item tables do too, so these count only as a last resort.
      const values = after.length ? after : /^\W*\d/.test(plain[index + 1] ?? "") ? headedAmount(amounts[index + 1]) : [];
      // A bare total followed by words often prints other amounts after its own.
      const ownAmountFirst = label === BARE_TOTAL && !/^total\s+-?\d/.test(plain[index]);
      const value = ownAmountFirst ? values[0] : values.at(-1);
      if (value > 0) (after.length ? found : headed).push(value);
    }
    if (!found.length) found.push(...headed);
    if (!found.length) continue;
    const confirmed = found.find((value) => isTaxInclusive(value, amounts.flat()));
    return confirmed ?? misreadOf(found[0], amounts) ?? found[0];
  }
  return taxRowTotals(amounts).at(0) ?? null;
}

/** In a row of totals, the amount that includes the two others. Otherwise the first one. */
function headedAmount(row) {
  const inclusive = row.find((value) => isTaxInclusive(value, row));
  return inclusive ? [inclusive] : row.slice(0, 1);
}

/** Net and tax printed side by side at a French VAT rate, added together. */
function taxRowTotals(amounts) {
  return amounts.flatMap((row) => row.slice(0, -1).flatMap((net, index) => {
    const tax = row[index + 1];
    const atKnownRate = [0.2, 0.1, 0.055].some((rate) => Math.abs(net * rate - tax) <= 1);
    return net > 100 && tax > 0 && atKnownRate ? [net + tax] : [];
  }));
}

/** A scanned total that differs from net plus tax by one digit was misread. */
function misreadOf(total, amounts) {
  const printed = String(total);
  return taxRowTotals(amounts).find((sum) => {
    const expected = String(sum);
    // One cent is rounding, not a misread digit.
    return Math.abs(sum - total) > 1 && expected.length === printed.length && [...expected].filter((digit, index) => digit !== printed[index]).length === 1;
  });
}

/** True when two printed amounts (net and tax) add up to this one. */
function isTaxInclusive(total, amounts) {
  const printed = new Set(amounts.filter((value) => value > 0));
  return [...printed].some((net) => net < total && net >= total / 2 && total - net >= total * 0.02 && printed.has(total - net));
}

function amountsIn(value) {
  return [...value.matchAll(AMOUNT)].flatMap(([printed]) => {
    const cents = parsePrintedEuroAmount(printed);
    return cents === null ? [] : [cents];
  });
}

/** @param {string} value @returns {number | null} */
export function parsePrintedEuroAmount(value) {
  const normalized = value.replace(/[\s\u00a0\u202f]/g, "").replace(/[.,](?=\d{3}(?:[,.]|$))/g, "").replace(",", ".");
  try { return parseEuroToCents(normalized); } catch { return null; }
}

const NOT_AN_ITEM = /^(?:ttc|ht)\b|\b(?:total|sous-total|tva|dont|payer|regler|regle|reglement|montant|acompte|solde|iban|siret|capital|carte|cartes|especes?|avoir|rendu|remise|penalite|indemnite|escompte|eco-?part\w*|frais de recouvrement|echeance|base ht|reprise|appelez|summe|umsatzsteuer|gesamtwert|taux)\b/;

/**
 * Columns are not labelled in a text line. Only a quantity and a unit price that give the printed total are kept.
 * @param {string} columns @param {number} lineTotalCents
 */
function quantityAndPrice(columns, lineTotalCents) {
  const values = [...columns.matchAll(/(?<![\d.,])\d{1,7}(?:[.,]\d{1,3})?(?![\d.,])/g)].map(([printed]) => printed.replace(",", ".")).slice(-12);
  const isPrice = (value) => /\.\d{2}$/.test(value);
  const found = new Map();
  values.forEach((quantity, index) => values.forEach((price, other) => {
    if (index === other || !isPrice(price) || !(Number(quantity) > 0)) return;
    // When both could be the price, the quantity is printed first.
    if (other < index && isPrice(quantity)) return;
    const unitPriceCents = Math.round(Number(price) * 100);
    // A price of 1.00 makes any total look like a quantity.
    if (unitPriceCents === 100 && !Number.isInteger(Number(quantity))) return;
    if (Math.round(Number(quantity) * unitPriceCents) === lineTotalCents) found.set(`${Number(quantity)}|${unitPriceCents}`, { quantity, unitPriceCents });
  }));
  return found.size === 1 ? [...found.values()][0] : {};
}

/** @param {Page} page */
export function extractLineItems(page) {
  return page.text.split(/\r?\n/).flatMap((raw) => {
    const line = raw.trim();
    const tail = line.match(/(-?(?:\d{1,3}(?:[ .\u00a0\u202f]\d{3})+|\d+)[.,]\d{2})\s*(?:€|EUR)?\s*(?:\d|[A-Za-z]{1,2}\d?)?$/u);
    if (!tail || NOT_AN_ITEM.test(fold(line))) return [];
    const amounts = [...line.matchAll(AMOUNT)];
    const lineTotalCents = parsePrintedEuroAmount(amounts.at(-1)?.[0] ?? tail[1]);
    if (!lineTotalCents || lineTotalCents <= 0) return [];
    // Quantities, unit prices and rates sit between the description and the total.
    const description = line.slice(0, tail.index).replace(/(?:\s+(?:-?[\d.,]+(?:\s*(?:€|%|EUR))?|€|%|x|\|))+\s*$/iu, "").replace(/[|:;\s-]+$/, "").trim();
    if ((description.match(/\p{L}/gu) ?? []).length < 3) return [];
    // A quantity printed with its unit stays in the description: « Parquet 2,50 m² ».
    const withUnit = description.search(/\s\d{1,7}(?:[.,]\d{1,3})? ?(?:m[²2³3l]?|h|kg|l|u|pces?)$/iu);
    return [{ description: description.slice(0, 500), lineTotalCents, ...readLineDetails(quantityAndPrice(line.slice(withUnit < 0 ? description.length : withUnit), lineTotalCents)), sourcePage: page.page, confidence: page.confidence, source: page.source }];
  });
}
