import { formatEuroCents } from "../../../../packages/domain/src/money.js";
import { PAYERS } from "../invoice-actions";
import DocumentLink from "../document-link";
import { frenchDate, reviewStatusLabel } from "../ledger-format";
import type { Entry, Ledger } from "./ledger-types";

export const entryTitle = (entry: Entry) => entry.description || "Sans libellé";

/** Cells shared by the register, its archive and the import preview. */
export function entryCells(entry: Entry, { propertyName, categories }: Pick<Ledger, "propertyName" | "categories">) {
  const label = (code: string | null) => categories.find((item) => item.code === code && item.entryType === entry.entryType)?.label ?? code;
  const category = entry.allocations?.length
    ? <>Répartie{entry.allocations.map((part) => <small key={part.categoryCode}>{part.categoryLabel ?? label(part.categoryCode)} : {formatEuroCents(part.amountCents)}</small>)}</>
    : entry.categoryLabel ?? label(entry.categoryCode);
  const internal = entry.internalOnlyCents ?? 0;
  return {
    date: frenchDate(entry.occurredOn),
    title: <><span>{entryTitle(entry)}</span>
      {entry.paidBy && <small>Payé par {PAYERS[entry.paidBy]}</small>}
      {(entry.documents ?? []).map((file) => <DocumentLink key={file.id} id={file.id}>{file.originalFilename}</DocumentLink>)}</>,
    property: entry.buildingRef ? <>{propertyName(entry.buildingRef)}{entry.unitRef && <small>{entry.unitRef}</small>}</> : "À préciser",
    category: <>{category ?? "Non classée"}<small>{entry.entryType === "income" ? "Recette" : "Dépense"}</small></>,
    status: <>{reviewStatusLabel(entry.reviewStatus)}{entry.reviewStatus === "excluded" && <small>Hors totaux</small>}</>,
    amount: <>{entry.entryType === "expense" && "− "}{formatEuroCents(entry.amountCents)}{internal > 0 && <small>dont {formatEuroCents(internal)} internes</small>}</>,
  };
}
