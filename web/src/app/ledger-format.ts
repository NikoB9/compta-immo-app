import { frenchDate } from "../../../packages/domain/src/text.js";

export { frenchDate };

const REVIEW_LABELS: Record<string, string> = { needs_review: "À vérifier", draft: "Brouillon", confirmed: "Vérifiée", excluded: "Exclue" };

export function reviewStatusLabel(status: string) {
  return REVIEW_LABELS[status] ?? status;
}

export function localToday() {
  const date = new Date();
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
}

export type LedgerTab = "ecritures" | "factures" | "revue" | "reglages";

/** @param row identifier of the entry or invoice to show on arrival */
export function ledgerUrl({ tab, year, row, workspaceId }: { tab: LedgerTab; year: number; row?: string; workspaceId?: string }) {
  const params = new URLSearchParams({ onglet: tab, annee: String(year) });
  if (workspaceId) params.set("espace", workspaceId);
  if (row) params.set("ligne", row);
  return `/comptabilite?${params}`;
}
