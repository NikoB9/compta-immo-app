import { lineAmountsDiffer, linesTotalWithTax, type AmountBasis } from "../../../packages/domain/src/invoice-lines.js";
import { formatEuroCents } from "../../../packages/domain/src/money.js";

type Line = {
  quantity: string | null; unit: string | null; unitPriceCents: number | null; amountBasis: AmountBasis;
  taxRateBasisPoints: number | null; lineTotalCents: number | null; reviewStatus?: string;
};

export const LINE_AMOUNTS_WARNING = "quantité × prix ≠ total : remise ou erreur de lecture";

export function basisLabel({ amountBasis, taxRateBasisPoints }: Pick<Line, "amountBasis" | "taxRateBasisPoints">) {
  const basis = amountBasis === "before_tax" ? "HT" : amountBasis === "after_tax" ? "TTC" : "";
  const tax = taxRateBasisPoints === null ? "" : `TVA ${String(taxRateBasisPoints / 100).replace(".", ",")} %`;
  return [basis, tax].filter(Boolean).join(" · ");
}

export function quantityLabel({ quantity, unit }: Pick<Line, "quantity" | "unit">) {
  return quantity ? [quantity.replace(".", ","), unit].filter(Boolean).join(" ") : "";
}

/** Example: « 2 L × 62,50 € = 125,00 € · TTC · TVA 20 % ». */
export function lineAmounts(line: Line) {
  const detail = [quantityLabel(line), line.unitPriceCents === null ? "" : formatEuroCents(line.unitPriceCents)].filter(Boolean).join(" × ");
  const total = line.lineTotalCents === null ? "montant à préciser" : formatEuroCents(line.lineTotalCents);
  return [detail ? `${detail} = ${total}` : total, basisLabel(line), lineAmountsDiffer(line) ? LINE_AMOUNTS_WARNING : ""].filter(Boolean).join(" · ");
}

/** Compares the lines with the invoice, to notice one that the reading missed. Silent when the lines do not say enough. */
export function LinesTotalCheck({ lines, totalCents }: { lines: Line[]; totalCents: number | null }) {
  const sum = linesTotalWithTax(lines);
  if (sum === null || totalCents === null) return null;
  const gap = totalCents - sum;
  if (Math.abs(gap) <= Math.max(2, lines.length)) return <p>Les lignes correspondent au total de la facture.</p>;
  return <p className="ledger-error">Les lignes font {formatEuroCents(sum)} TTC pour une facture de {formatEuroCents(totalCents)}, soit {formatEuroCents(Math.abs(gap))} {gap > 0 ? "de moins" : "de plus"}. Vérifiez s’il y a une ligne manquante, une remise ou des frais.</p>;
}
