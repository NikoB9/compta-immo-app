import type { InvoicePayment, RunAction } from "../invoice-actions";
export type { ReviewNote } from "@/server/ledger/review-notes";

type Allocation = { categoryCode: string; categoryLabel?: string | null; amountCents: number };
type Attachment = { id: string; originalFilename: string; invoiceId?: string | null; projectId?: string | null };
export type Entry = {
  id: string; taxYear: number; occurredOn: string; entryType: "income" | "expense"; description: string; categoryCode: string | null; categoryLabel?: string | null;
  amountCents: number; administrativeAmountCents?: number; internalOnlyCents?: number; currency: string; buildingRef: string | null; unitRef: string | null;
  documentRef: string | null; reviewStatus: string; sourceReviewStatus?: string;
  documents?: Attachment[]; allocations?: Allocation[]; linkedInvoicePayment?: boolean; linkedProjectMovement?: boolean; paidBy?: InvoicePayment["paidBy"] | null; archivedAt?: string | null;
};
export type ReviewStatus = "needs_review" | "confirmed" | "excluded";
export type Category = { code: string; label: string; entryType: "income" | "expense" };
export type InvoiceLine = {
  id: string; lineNumber: number; description: string; quantity: string | null; unit: string | null; unitPriceCents: number | null;
  amountBasis: "before_tax" | "after_tax" | "unknown"; taxRateBasisPoints: number | null; taxAmountCents: number | null; lineTotalCents: number | null;
  sourcePage: number | null; reviewStatus: ReviewStatus;
};
export type AccountingInvoice = {
  id: string; supplierName: string; invoiceNumber: string | null; invoiceDate: string | null; totalCents: number; paidCents: number;
  refundedCents?: number; payments?: InvoicePayment[]; buildingId: string; unitRef: string | null; documentId: string; filename: string;
  reviewStatus: string; projectId: string | null; ocrText: string | null; ocrLines: InvoiceLine[];
};
export type Building = {
  workspace_id: string; building_id: string; building_label: string; active: boolean; address_line1: string; postal_code: string; locality: string;
  units: Array<{ id: string; reference: string; description: string | null; active: boolean }>;
};
export type Session = {
  workspaces: Array<{ workspace_id: string; workspace_name: string }>;
  projects: Array<{ project_id: string; workspace_id: string; building_id: string; project_name: string; status: string }>;
  buildings: Building[];
};

/** What the page shares with its tabs. Each tab owns the rest: open forms, drafts, previews. */
export type Ledger = {
  workspaceId: string;
  year: number;
  /** Property chosen at the top of the page, or "" for all of them. */
  buildingId: string;
  buildings: Building[];
  projects: Session["projects"];
  categories: Category[];
  loading: boolean;
  busy: boolean;
  /** Identifier of the record that a link asked for. */
  linkedRow: string | null;
  /** Runs a change, reloads the year, then shows the returned text. An empty text shows nothing. */
  run: RunAction;
  /** Runs something that changes no record, such as a download, and shows its error if it fails. */
  attempt: (task: () => void | Promise<void>) => void;
  /** Changes when the data may have changed, for what a tab loads by itself. */
  revision: string;
  propertyName: (buildingRef: string | null) => string;
};
