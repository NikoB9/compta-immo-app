import { parseEuroToCents } from "../../../../packages/domain/src/money.js";
import { fileFingerprint, rememberAttempt } from "../attempt-key";
import { requestJson, uploadDocument } from "../request-json";

/** The place a project form records into. */
export type ProjectScope = { workspaceId: string; projectId: string };

/** A movement of the debours pot, as the endpoint takes it, without its proof. */
export type MovementRequest = {
  type: string;
  occurredOn: string;
  paidBy?: string;
  receivedBy?: string;
  paidInCash: boolean;
  note: string;
} & ({ amountCents: number } | { allocations: Array<{ invoiceId: string; amountCents: number }> });

export const CASH_PROOF_ERROR = "Ne joignez pas une preuve de virement à un paiement liquide.";

/**
 * Stores a file among the private documents of the project and returns its id. `asDocument` shares it in the
 * Documents section (quote, plan, photo); otherwise it waits for the invoice or the proof that uses it.
 */
export async function uploadToProject(file: File, { workspaceId, projectId }: ProjectScope, asDocument = false) {
  return (await uploadDocument(file, workspaceId, { "x-project-id": projectId, ...(asDocument && { "x-shared-document": "1" }) })).id;
}

/** Reads the movement a form describes, with its proof. Throws the message to show when the form is not valid. */
export function parseMovementForm(form: HTMLFormElement): { request: MovementRequest; proof: File | null } {
  const data = new FormData(form);
  const type = String(data.get("type"));
  const invoiceIds = data.getAll("allocationInvoiceId").map(String);
  if (!invoiceIds.length && (type === "supplier_payment" || type === "supplier_refund")) throw new Error("Cochez la ou les factures concernées.");
  let amount: { amountCents: number } | { allocations: Array<{ invoiceId: string; amountCents: number }> };
  try {
    const positive = (value: FormDataEntryValue | null) => { const cents = parseEuroToCents(String(value)); if (cents <= 0) throw new RangeError(); return cents; };
    amount = invoiceIds.length
      ? { allocations: invoiceIds.map((invoiceId) => ({ invoiceId, amountCents: positive(data.get(`allocationAmount:${invoiceId}`)) })) }
      : { amountCents: positive(data.get("amount")) };
  } catch { throw new Error("Saisissez des montants positifs, avec deux décimales au maximum."); }
  const file = data.get("proof");
  const proof = file instanceof File && file.size ? file : null;
  const paidInCash = data.get("paidInCash") === "on";
  if (paidInCash && proof && type !== "supplier_refund") throw new Error(CASH_PROOF_ERROR);
  if (type === "supplier_refund" && !proof) throw new Error("Joignez un justificatif du remboursement réellement reçu.");
  return {
    request: {
      type,
      occurredOn: String(data.get("occurredOn")),
      ...amount,
      ...(type === "supplier_refund" ? { receivedBy: String(data.get("receivedBy")) } : type === "supplier_payment" ? { paidBy: String(data.get("paidBy")) } : {}),
      paidInCash,
      note: String(data.get("note") ?? ""),
    },
    proof,
  };
}

/**
 * Records a movement with its proof, once even when it is sent again. Shared by the movement drafts, the payment of a new invoice
 * and the reimbursement form of the pot. The caller forgets the attempt once the page shows the movement.
 */
export async function postMovement(request: MovementRequest, proof: File | null, scope: ProjectScope, storageKey: string, confirmDuplicate: boolean) {
  const fingerprint = JSON.stringify({ projectId: scope.projectId, ...request, proof: proof && fileFingerprint(proof) });
  const { attempt, save } = rememberAttempt(storageKey, fingerprint, () => ({ key: crypto.randomUUID(), evidenceDocumentId: null as string | null }));
  if (proof && !attempt.evidenceDocumentId) {
    attempt.evidenceDocumentId = await uploadToProject(proof, scope);
    save();
  }
  await requestJson(`/api/projects/${encodeURIComponent(scope.projectId)}/debours`, "POST", {
    ...request,
    evidenceDocumentId: attempt.evidenceDocumentId,
    idempotencyKey: attempt.key,
    confirmDuplicate,
  });
}
