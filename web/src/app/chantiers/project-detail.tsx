"use client";

import { useEffect, useState } from "react";
import { useRefreshOnReturn } from "../use-refresh-on-return";
import type { FormEvent } from "react";
import Image from "next/image";
import { formatEuroCents, parseEuroToCents, parseTaxRate } from "../../../../packages/domain/src/money.js";
import { extractInvoiceLocally, extractMandateAmountProposal, parseMandateAmountEdit, type MandateAmountProposal } from "./invoice-ocr";
import { changePayer, InvoiceCorrection, InvoicePayments, InvoiceProjectChange, PAYERS, type RunAction } from "../invoice-actions";
import { lineAmountsDiffer } from "../../../../packages/domain/src/invoice-lines.js";
import { invoiceSettlements, type InvoiceSettlement as Settlement } from "../../../../packages/domain/src/invoice-settlement.js";
import type { AllocationChoice } from "./invoice-allocations";
import { basisLabel, LINE_AMOUNTS_WARNING, LinesTotalCheck, quantityLabel } from "../invoice-lines";
import InvitationLink, { type CreatedInvitation } from "../invitation-link";
import { useAiReader } from "../invoice-reader";
import { forgetAttempt } from "../attempt-key";
import DraftList from "../draft-list";
import InvoiceDraftForm from "./invoice-draft-form";
import MovementDraftForm, { INVOICE_ALLOCATIONS, MOVEMENT_SAVED, movementLabel, recordMovement } from "./movement-draft-form";
import { uploadToProject } from "./project-upload";
import { frenchDate, localToday } from "../ledger-format";
import { centsInput, requestJson } from "../request-json";
import ProjectExportLink from "./project-export-link";
import PotOverview, { type PotSummary } from "./pot-overview";
import type { Building, Project, ReusableProfile } from "./project-types";
import type { Invitation } from "@/server/ledger/people";

type InvoiceLine = { id: string; lineNumber: number; description: string; quantity: string | null; unit: string | null; unitPriceCents: number | null; amountBasis: "before_tax" | "after_tax" | "unknown"; taxRateBasisPoints: number | null; taxAmountCents: number | null; lineTotalCents: number | null; sourcePage: number | null; confidence: string | null; source: "native_pdf_text" | "local_ocr" | "litellm" | null; reviewStatus: "needs_review" | "confirmed" | "excluded" };
type Invoice = { id: string; supplierName: string; invoiceNumber: string | null; invoiceDate: string | null; totalCents: number; documentId: string; extractionStatus: "needs_review" | "confirmed"; receipted: boolean; lineItems: InvoiceLine[] };
export type Movement = {
  id: string; movementType: string; occurredOn: string; amountCents: number; invoiceId: string | null;
  evidenceDocumentId: string | null; paidInCash: boolean; note: string | null; supplierName: string | null;
  invoiceNumber: string | null; invoiceTotalCents: number | null; invoiceDocumentId: string | null;
  /** A receipted invoice proves its payment by itself. */
  invoiceReceipted: boolean;
  financialEntryId: string | null;
  paidBy: "owner" | "mandatary" | "other";
  /** Missing on payments recorded before payments had their own row. */
  paymentId: string | null;
  receivedBy: "owner" | "mandatary" | "other" | null;
};
const INVITATION_LABELS: Record<Invitation["status"], string> = { pending: "Lien pas encore ouvert", opened: "Connectée, invitation à accepter", expired: "Expirée", revoked: "Révoquée", accepted: "Acceptée" };
type ProjectInvitation = { id: string; email: string; expiresAt: string; status: Invitation["status"]; createdAt: string; userId: string | null };
export type Mandate = {
  id: string; title: string; status?: "imported" | "draft" | "to_sign" | "signed"; imported?: boolean; archivedAt?: string | null; sourceDocumentId?: string | null; originalFilename?: string | null; createdAt?: string; amountLimitCents?: number | null; amountLimitReviewStatus?: "needs_review" | "confirmed" | null; amountLimitEvidence?: string | null; mandateData: {
    parties: Record<"mandant" | "mandataire", {
      name: string; email: string; address: string; partyStatus?: "individual" | "professional";
      companyName?: string | null; siret?: string | null;
    }>;
    project: { purpose: string; address: string }; amountLimitCents: number | null; authorizedMaterials: string[];
    terms: string; effectiveOn: string; expiresOn: string;
  } | null; contentSha256: string | null; yourPartyRole: "mandant" | "mandataire" | null;
  signatures: Array<{ partyRole: "mandant" | "mandataire"; signerEmail: string; signerName: string; signedAt: string; signatureImageDocumentId: string | null }>;
};
type MandateData = NonNullable<Mandate["mandateData"]> & { version: 2 };
type Detail = {
  project: Project;
  invoices: Invoice[];
  allInvoices: Array<Pick<Invoice, "id" | "supplierName" | "invoiceNumber" | "invoiceDate" | "totalCents" | "documentId" | "receipted">>;
  attachments?: Array<{ id: string; filename: string }>;
  invoiceCount: number;
  movements: Movement[];
  summary: PotSummary;
};

function projectDetailUrl(projectId: string, search: string, min: string, max: string) {
  const params = new URLSearchParams();
  if (search.trim()) params.set("q", search.trim());
  if (min.trim()) params.set("min", min.trim());
  if (max.trim()) params.set("max", max.trim());
  const suffix = params.toString();
  return `/api/projects/${encodeURIComponent(projectId)}/debours${suffix ? `?${suffix}` : ""}`;
}

function buildingAddress(building: Building | undefined) {
  if (!building) return "";
  return [building.address_line1, building.address_line2, `${building.postal_code} ${building.locality}`].filter(Boolean).join(", ");
}

function mandateDataFromForm(data: FormData): MandateData {
  const amountLimitCents = parseEuroToCents(String(data.get("amountLimit") ?? ""));
  if (amountLimitCents <= 0) throw new RangeError("Saisissez un plafond de dépenses positif.");
  const party = (role: "mandant" | "mandataire") => ({
    name: String(data.get(`${role}Name`) ?? ""),
    email: String(data.get(`${role}Email`) ?? ""),
    address: String(data.get(`${role}Address`) ?? ""),
    partyStatus: String(data.get(`${role}Status`) ?? "individual") as "individual" | "professional",
    companyName: String(data.get(`${role}CompanyName`) ?? "").trim() || null,
    siret: String(data.get(`${role}Siret`) ?? "").trim() || null,
  });
  return {
    version: 2,
    parties: { mandant: party("mandant"), mandataire: party("mandataire") },
    project: { purpose: String(data.get("purpose") ?? ""), address: String(data.get("address") ?? "") },
    amountLimitCents,
    authorizedMaterials: String(data.get("materials") ?? "").split(/\r?\n/).map((item) => item.trim()).filter(Boolean),
    terms: String(data.get("terms") ?? ""),
    effectiveOn: String(data.get("effectiveOn") ?? ""),
    expiresOn: String(data.get("expiresOn") ?? ""),
  };
}

function optionalEuroInput(value: string) {
  return value.trim() ? parseEuroToCents(value) : null;
}

/** Never blocks anything: it tells what is left to collect before the accounts are presented. */
function proofStatus(movement: Movement) {
  if (movement.evidenceDocumentId) return "Justificatif joint";
  if (movement.movementType === "supplier_payment" && movement.invoiceReceipted) return "Facture acquittée, vaut preuve";
  return "Sans preuve de paiement";
}

/** Everything that belongs to one project. The page remounts it when the selection changes, so no draft leaks between projects. */
export default function ProjectDetail({ project: selectedProject, projects, building: selectedBuilding, profile, onProjectChange }: {
  project: Project; projects: Project[]; building: Building | undefined; profile: ReusableProfile | null; onProjectChange: (project: Project) => void;
}) {
  const projectId = selectedProject.id;
  const workspaceId = selectedProject.workspace_id;
  const canAdd = selectedProject.can_edit && selectedProject.status === "active";
  const scope = { workspaceId, projectId };
  const [mandantPartyStatus, setMandantPartyStatus] = useState<"individual" | "professional">(profile?.partyStatus ?? "individual");
  const [mandatairePartyStatus, setMandatairePartyStatus] = useState<"individual" | "professional">("individual");
  const [useSavedMandateSignature, setUseSavedMandateSignature] = useState<Record<string, boolean>>({});
  const revision = useRefreshOnReturn();
  const [detail, setDetail] = useState<Detail | null>(null);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [potFeedback, setPotFeedback] = useState<{ kind: "success" | "error"; text: string } | null>(null);
  const [invoiceSearch, setInvoiceSearch] = useState("");
  const [invoiceMin, setInvoiceMin] = useState("");
  const [invoiceMax, setInvoiceMax] = useState("");
  const ai = useAiReader(selectedProject.can_edit ? workspaceId : "");
  const [projectInvitations, setProjectInvitations] = useState<ProjectInvitation[]>([]);
  const [inviteEmail, setInviteEmail] = useState("");
  const [createdInvitation, setCreatedInvitation] = useState<CreatedInvitation | null>(null);
  const [mandates, setMandates] = useState<Mandate[]>([]);
  const [mandatesLoaded, setMandatesLoaded] = useState(false);
  const [mandateBusyKeys, setMandateBusyKeys] = useState<Set<string>>(() => new Set());
  const [mandateFeedback, setMandateFeedback] = useState<{ key: string; kind: "success" | "error"; text: string } | null>(null);
  const [includeArchivedMandates, setIncludeArchivedMandates] = useState(false);
  const [mandateOcrProposal, setMandateOcrProposal] = useState<MandateAmountProposal | null>(null);
  const [mandateOcrBusy, setMandateOcrBusy] = useState(false);
  const [mandateOcrMessage, setMandateOcrMessage] = useState("");
  const visibleInvoices = detail?.invoices ?? [];

  useEffect(() => {
    let active = true;
    const timer = setTimeout(() => {
      requestJson<Detail>(projectDetailUrl(projectId, invoiceSearch, invoiceMin, invoiceMax)).then((result) => {
        if (active) { setDetail(result); setError(""); }
      }).catch((cause: unknown) => {
        if (active) setError(cause instanceof Error ? cause.message : "Débours indisponibles.");
      });
    }, 250);
    return () => { active = false; clearTimeout(timer); };
  }, [projectId, invoiceSearch, invoiceMin, invoiceMax, revision]);

  useEffect(() => {
    if (!selectedProject.can_edit) return;
    let active = true;
    requestJson<{ invitations: ProjectInvitation[] }>(`/api/projects/${encodeURIComponent(projectId)}/invitations`).then((result) => {
      if (active) setProjectInvitations(result.invitations);
    }).catch((cause: unknown) => {
      if (active) setError(cause instanceof Error ? cause.message : "Invitations indisponibles.");
    });
    return () => { active = false; };
  }, [projectId, selectedProject.can_edit]);

  useEffect(() => {
    let active = true;
    requestJson<Mandate[]>(`/api/projects/${encodeURIComponent(projectId)}/mandates${includeArchivedMandates && selectedProject.can_edit ? "?includeArchived=1" : ""}`).then((result) => {
      if (active) { setMandates(result); setMandatesLoaded(true); }
    }).catch((cause) => {
      if (active) setError(cause instanceof Error ? cause.message : "Mandats indisponibles.");
    });
    return () => { active = false; };
  }, [projectId, includeArchivedMandates, selectedProject.can_edit]);

  const reloadDetail = async () => setDetail(await requestJson(projectDetailUrl(selectedProject.id, invoiceSearch, invoiceMin, invoiceMax)));

  const run: RunAction = (task) => void (async () => {
    setSaving(true); setError(""); setMessage("");
    try {
      const done = await task();
      await reloadDetail();
      setMessage(done);
    } catch (cause) { setError(cause instanceof Error ? cause.message : "L’opération n’a pas abouti."); }
    finally { setSaving(false); }
  })();

  function saveInvoiceLine(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const data = new FormData(form);
    const amountBasis = String(data.get("amountBasis"));
    const status = String(data.get("reviewStatus"));
    run(async () => {
      await requestJson(`/api/projects/${encodeURIComponent(selectedProject.id)}/invoices/${encodeURIComponent(String(data.get("invoiceId")))}/lines/${encodeURIComponent(String(data.get("lineId")))}`, "PATCH", {
        description: String(data.get("description")),
        quantity: String(data.get("quantity")) || null,
        unit: String(data.get("unit")) || null,
        unitPriceCents: optionalEuroInput(String(data.get("unitPrice"))),
        amountBasis,
        taxRateBasisPoints: parseTaxRate(String(data.get("taxRate"))),
        taxAmountCents: optionalEuroInput(String(data.get("taxAmount"))),
        lineTotalCents: optionalEuroInput(String(data.get("lineTotal"))),
        reviewStatus: status,
      });
      return "Ligne mise à jour. Le statut de revue est enregistré.";
    });
  }

  function confirmInvoiceReview(invoice: Invoice) {
    if (!selectedProject.can_edit) return;
    run(async () => {
      await requestJson(`/api/projects/${encodeURIComponent(selectedProject.id)}/invoices/${encodeURIComponent(invoice.id)}`, "PATCH", {
        action: "confirm_review",
        visibleFields: {
          supplierName: invoice.supplierName,
          invoiceNumber: invoice.invoiceNumber,
          invoiceDate: invoice.invoiceDate,
          totalCents: invoice.totalCents,
        },
      });
      return "Informations de facture confirmées. Les paiements et le solde du pot n’ont pas été modifiés.";
    });
  }

  function deleteProjectInvoice(invoice: Invoice) {
    if (!window.confirm(`Supprimer la facture de ${invoice.supplierName} ? La suppression sera refusée si un paiement, mouvement ou écriture comptable y est lié.`)) return;
    run(async () => {
      await requestJson(`/api/accounting/invoices/${encodeURIComponent(invoice.id)}`, "DELETE");
      return "Facture supprimée. Le document original reste conservé dans les documents privés.";
    });
  }

  function cancelMovement(movement: Movement) {
    const ledgerNote = movement.financialEntryId ? " Son écriture comptable sera supprimée." : "";
    if (!window.confirm(`Annuler ce mouvement de ${formatEuroCents(movement.amountCents)} du ${frenchDate(movement.occurredOn)} ?${ledgerNote}`)) return;
    run(async () => {
      await requestJson(`/api/projects/${encodeURIComponent(selectedProject.id)}/debours`, "DELETE", { movementId: movement.id });
      return "Mouvement annulé. Les soldes sont à jour.";
    });
  }

  function saveProject(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    run(async () => {
      onProjectChange(await requestJson<Project>(`/api/projects/${encodeURIComponent(selectedProject.id)}`, "PATCH", { name: String(data.get("name")), status: String(data.get("status")) }));
      return "Chantier mis à jour.";
    });
  }

  /** The reimbursement form of the pot shows its outcome in the pot. */
  async function addPotMovement(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const storageKey = `compta:project-movement:${projectId}:pot`;
    setPotFeedback(null); setSaving(true);
    try {
      await recordMovement(form, scope, storageKey, false);
      await reloadDetail();
      forgetAttempt(storageKey);
      form.reset();
      setPotFeedback({ kind: "success", text: MOVEMENT_SAVED });
    } catch (cause) { setPotFeedback({ kind: "error", text: cause instanceof Error ? cause.message : "Enregistrement impossible." }); }
    finally { setSaving(false); }
  }

  function reconcileHistoricalRefund(movementId: string, invoiceId?: string) {
    run(async () => {
      const invoiceQuery = invoiceId ? `?invoiceId=${encodeURIComponent(invoiceId)}` : "";
      await requestJson(`/api/projects/${encodeURIComponent(selectedProject.id)}/debours/refunds/${encodeURIComponent(movementId)}/reconcile${invoiceQuery}`, "POST", {});
      return "Remboursement relié au registre annuel, avec le statut « à vérifier ».";
    });
  }

  async function invite(email: string, renew: boolean) {
    setSaving(true); setError(""); setMessage(""); setCreatedInvitation(null);
    try {
      const path = `/api/projects/${encodeURIComponent(selectedProject.id)}/invitations`;
      setCreatedInvitation(await requestJson<CreatedInvitation>(path, "POST", { email, renew }));
      setProjectInvitations((await requestJson<{ invitations: ProjectInvitation[] }>(path)).invitations);
      setInviteEmail("");
      setMessage("Invitation créée. Transmettez le lien uniquement à l’adresse invitée.");
    } catch (cause) { setError(cause instanceof Error ? cause.message : "Création de l’invitation impossible."); }
    finally { setSaving(false); }
  }

  async function revokeProjectInvitation(invitationId: string) {
    setSaving(true); setError(""); setMessage("");
    try {
      await requestJson(`/api/projects/${encodeURIComponent(selectedProject.id)}/invitations/${encodeURIComponent(invitationId)}`, "DELETE");
      setCreatedInvitation(null);
      setProjectInvitations((current) => current.map((invitation) => invitation.id === invitationId ? { ...invitation, status: "revoked" as const } : invitation));
      setMessage("Invitation en attente révoquée.");
    } catch (cause) { setError(cause instanceof Error ? cause.message : "Révocation impossible."); }
    finally { setSaving(false); }
  }

  async function revokeProjectMember(userId: string) {
    setSaving(true); setError(""); setMessage("");
    try {
      await requestJson(`/api/projects/${encodeURIComponent(selectedProject.id)}/members/${encodeURIComponent(userId)}`, "DELETE");
      setProjectInvitations((current) => current.map((invitation) => invitation.userId === userId ? { ...invitation, userId: null } : invitation));
      setMessage("Accès retiré de ce chantier.");
    } catch (cause) { setError(cause instanceof Error ? cause.message : "Retrait de l'accès impossible."); }
    finally { setSaving(false); }
  }

  async function createMandate(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const data = new FormData(form);
    let mandateData: MandateData;
    try { mandateData = mandateDataFromForm(data); }
    catch (cause) {
      setMandateFeedback({ key: "create", kind: "error", text: cause instanceof Error ? cause.message : "Vérifiez le plafond du mandat." });
      return;
    }
    setMandateBusyKeys((current) => new Set(current).add("create"));
    setMandateFeedback(null);
    try {
      await requestJson(`/api/projects/${encodeURIComponent(selectedProject.id)}/mandates`, "POST", { title: String(data.get("title")), mandateData });
      setMandates(await requestJson(`/api/projects/${encodeURIComponent(selectedProject.id)}/mandates${includeArchivedMandates ? "?includeArchived=1" : ""}`));
      form.reset();
      setMandateFeedback({ key: "create", kind: "success", text: "Brouillon créé et visible dans la liste des mandats." });
    } catch (cause) { setMandateFeedback({ key: "create", kind: "error", text: cause instanceof Error ? cause.message : "Création du mandat impossible." }); }
    finally { setMandateBusyKeys((current) => { const next = new Set(current); next.delete("create"); return next; }); }
  }

  async function importMandate(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    {
      try {
        const editedAmount = parseMandateAmountEdit(String(form.get("amountLimit") ?? ""));
        if (editedAmount !== null) {
          form.set("amountLimitCents", String(editedAmount));
          form.set("amountLimitSource", mandateOcrProposal ? "local_ocr" : "manual");
          if (mandateOcrProposal) form.set("amountLimitEvidence", `${mandateOcrProposal.source === "native_pdf_text" ? "native_pdf_text" : "local_ocr_tesseract"} · page ${mandateOcrProposal.page} · ${mandateOcrProposal.evidence}`);
        }
      } catch { setMandateFeedback({ key: "import", kind: "error", text: "Corrigez le montant proposé ou laissez-le vide." }); return; }
    }
    const formElement = event.currentTarget;
    setMandateBusyKeys((current) => new Set(current).add("import"));
    setMandateFeedback(null);
    try {
      await requestJson(`/api/projects/${encodeURIComponent(selectedProject.id)}/mandates/import`, "POST", form);
      setMandates(await requestJson(`/api/projects/${encodeURIComponent(selectedProject.id)}/mandates${includeArchivedMandates ? "?includeArchived=1" : ""}`));
      formElement.reset();
      setMandateOcrProposal(null); setMandateOcrMessage("");
      setMandateFeedback({ key: "import", kind: "success", text: mandateOcrProposal ? "PDF importé. Le plafond OCR reste à vérifier par un humain." : "PDF du mandat importé et rattaché à ce chantier." });
    } catch (cause) { setMandateFeedback({ key: "import", kind: "error", text: cause instanceof Error ? cause.message : "Import du mandat impossible." }); }
    finally { setMandateBusyKeys((current) => { const next = new Set(current); next.delete("import"); return next; }); }
  }

  async function reviewMandatePdf(file: File | undefined) {
    setMandateOcrProposal(null); setMandateOcrMessage("");
    if (!file) return;
    setMandateOcrBusy(true);
    try {
      const result = await extractInvoiceLocally(file, setMandateOcrMessage);
      const proposal = extractMandateAmountProposal(result);
      setMandateOcrProposal(proposal);
      setMandateOcrMessage(proposal ? `Proposition OCR locale, page ${proposal.page}. Vérifiez le montant avant import.` : "Aucun plafond unique et explicite n’a été trouvé. Le montant reste vide.");
    } catch (cause) { setMandateOcrMessage(cause instanceof Error ? cause.message : "OCR local indisponible."); }
    finally { setMandateOcrBusy(false); }
  }

  async function updateMandate(mandate: Mandate, action: "archive" | "restore" | "ready_to_sign" | "review_amount" | "edit", amountLimitCents?: number, title?: string, mandateData?: MandateData) {
    setMandateBusyKeys((current) => new Set(current).add(mandate.id));
    setMandateFeedback(null);
    try {
      await requestJson(`/api/projects/${encodeURIComponent(selectedProject.id)}/mandates/${encodeURIComponent(mandate.id)}`, "PATCH", { action, amountLimitCents, title, mandateData });
      setMandates(await requestJson(`/api/projects/${encodeURIComponent(selectedProject.id)}/mandates${includeArchivedMandates ? "?includeArchived=1" : ""}`));
      const text = action === "archive" ? "Mandat déplacé dans la corbeille. Son PDF et ses signatures sont conservés." : action === "restore" ? "Mandat restauré dans la liste active." : action === "ready_to_sign" ? "Mandat prêt à signer par les parties désignées." : action === "review_amount" ? "Plafond vérifié et confirmé." : "Brouillon modifié et enregistré.";
      setMandateFeedback({ key: mandate.id, kind: "success", text });
    } catch (cause) { setMandateFeedback({ key: mandate.id, kind: "error", text: cause instanceof Error ? cause.message : "Modification du mandat impossible." }); }
    finally { setMandateBusyKeys((current) => { const next = new Set(current); next.delete(mandate.id); return next; }); }
  }

  async function editMandate(event: FormEvent<HTMLFormElement>, mandate: Mandate) {
    event.preventDefault();
    const formData = new FormData(event.currentTarget);
    try {
      const mandateData = mandateDataFromForm(formData);
      await updateMandate(mandate, "edit", undefined, String(formData.get("title") ?? ""), mandateData);
    } catch (cause) {
      setMandateFeedback({ key: mandate.id, kind: "error", text: cause instanceof Error ? cause.message : "Vérifiez les informations du mandat." });
    }
  }

  function mandateStatusLabel(mandate: Mandate) {
    if (mandate.archivedAt) return "Archivé";
    if (mandate.status === "imported" || mandate.imported) return "Importé";
    if (mandate.status === "signed") return "Signé";
    if (mandate.status === "to_sign") return "À signer";
    return "Brouillon";
  }

  const activeMandates = mandates.filter((mandate) => !mandate.archivedAt);
  const mandateSections = [
    { title: "Mandats signés et mandats importés", items: activeMandates.filter((mandate) => mandate.status === "signed" || mandate.imported || mandate.status === "imported") },
    { title: "Mandats à valider ou à signer", items: activeMandates.filter((mandate) => !mandate.imported && mandate.status !== "imported" && mandate.status !== "signed") },
    ...(includeArchivedMandates ? [{ title: "Corbeille", items: mandates.filter((mandate) => Boolean(mandate.archivedAt)) }] : []),
  ];
  const mandateRows = mandateSections.flatMap((section) => section.items.length
    ? [{ kind: "heading" as const, title: section.title }, ...section.items.map((mandate) => ({ kind: "mandate" as const, mandate }))]
    : []);

  function saveMovementEvidence(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!selectedProject.can_edit) return;
    const data = new FormData(event.currentTarget);
    const file = data.get("evidenceFile");
    if (!(file instanceof File) || !file.size) { setError("Choisissez le justificatif à joindre."); return; }
    run(async () => {
      const evidenceDocumentId = await uploadToProject(file, scope);
      await requestJson(`/api/projects/${encodeURIComponent(selectedProject.id)}/debours`, "PATCH", {
        movementId: String(data.get("movementId")),
        evidenceDocumentId,
      });
      return "Justificatif associé au mouvement. L’ancien fichier reste conservé dans les documents du chantier.";
    });
  }

  function removeMovementEvidence(movementId: string) {
    if (!selectedProject.can_edit) return;
    run(async () => {
      await requestJson(`/api/projects/${encodeURIComponent(selectedProject.id)}/debours`, "PATCH", {
        movementId,
        evidenceDocumentId: null,
      });
      return "Justificatif retiré du mouvement. Le fichier reste conservé dans les documents du chantier.";
    });
  }

  async function signMandate(event: FormEvent<HTMLFormElement>, mandate: Mandate) {
    event.preventDefault();
    if (!mandate.yourPartyRole) return;
    const form = event.currentTarget;
    const data = new FormData(form);
    if (data.get("consent") !== "on") { setMandateFeedback({ key: mandate.id, kind: "error", text: "Cochez la confirmation de lecture et de consentement pour signer." }); return; }
    setMandateBusyKeys((current) => new Set(current).add(mandate.id));
    setMandateFeedback(null);
    try {
      const file = data.get("signatureImage");
      const useSavedSignature = data.get("useSavedSignature") === "on";
      if (useSavedSignature && file instanceof File && file.size) throw new Error("Choisissez l’image enregistrée dans le profil ou une image ponctuelle, pas les deux.");
      const payload = useSavedSignature
        ? { partyRole: mandate.yourPartyRole, signerName: String(data.get("signerName")), consent: true, useSavedSignature: true }
        : file instanceof File && file.size
        ? (() => {
          const form = new FormData();
          form.set("partyRole", mandate.yourPartyRole!);
          form.set("signerName", String(data.get("signerName")));
          form.set("consent", "true");
          form.set("signatureImage", file);
          return form;
        })()
        : { partyRole: mandate.yourPartyRole, signerName: String(data.get("signerName")), consent: true };
      await requestJson(`/api/projects/${encodeURIComponent(selectedProject.id)}/mandates/${encodeURIComponent(mandate.id)}/sign`, "POST", payload);
      setMandates(await requestJson(`/api/projects/${encodeURIComponent(selectedProject.id)}/mandates${includeArchivedMandates ? "?includeArchived=1" : ""}`));
      setMandateFeedback({ key: mandate.id, kind: "success", text: "Signature enregistrée avec le compte authentifié et l’empreinte du mandat." });
    } catch (cause) { setMandateFeedback({ key: mandate.id, kind: "error", text: cause instanceof Error ? cause.message : "Signature impossible." }); }
    finally { setMandateBusyKeys((current) => { const next = new Set(current); next.delete(mandate.id); return next; }); }
  }

  const paymentsByInvoice = new Map<string | null, Movement[]>();
  for (const movement of detail?.movements ?? []) {
    if (movement.movementType !== "supplier_payment") continue;
    paymentsByInvoice.set(movement.invoiceId, [...paymentsByInvoice.get(movement.invoiceId) ?? [], movement]);
  }
  const settlements = invoiceSettlements(detail?.allInvoices ?? [], detail?.movements ?? []);
  const settlementOf = (invoice: { id: string; totalCents: number }): Settlement =>
    settlements.get(invoice.id) ?? { remainingCents: invoice.totalCents, netPaidCents: 0, mandataryNetCents: 0, toReimburseCents: 0 };
  const owedToMandatary = detail?.summary.ownerOwesMandataryCents ?? 0;
  const allocationChoices = (type: string): AllocationChoice[] => {
    const rule = INVOICE_ALLOCATIONS[type];
    if (!rule) return [];
    return (detail?.allInvoices ?? []).flatMap((invoice) => {
      const suggestedCents = rule.cents(settlementOf(invoice));
      return rule.anyInvoice || suggestedCents > 0
        ? [{ id: invoice.id, supplierName: invoice.supplierName, invoiceNumber: invoice.invoiceNumber, invoiceDate: invoice.invoiceDate, suggestedCents }]
        : [];
    });
  };
  const linkedReimbursements = (invoiceId: string) => {
    const linked = (detail?.movements ?? []).filter((movement) => movement.movementType === "reimbursement" && movement.invoiceId === invoiceId);
    return { count: linked.length, totalCents: linked.reduce((total, movement) => total + movement.amountCents, 0) };
  };

  function setReceipted(invoice: Invoice, receipted: boolean) {
    run(async () => {
      await requestJson(`/api/projects/${encodeURIComponent(selectedProject.id)}/invoices/${encodeURIComponent(invoice.id)}`, "PATCH", { action: "set_receipted", receipted });
      return receipted ? "Facture notée acquittée. Elle vaut preuve de paiement." : "Facture notée non acquittée.";
    });
  }

  /** What the mandatary still waits for on this invoice. Advances and reimbursements not linked to an invoice can already cover it. */
  function mandataryStatus(settlement: Settlement) {
    if (!settlement.mandataryNetCents) return null;
    if (!settlement.toReimburseCents) return "Remboursé au mandataire";
    if (!owedToMandatary) return "Mandataire déjà couvert par une avance ou un remboursement non relié";
    return `Reste ${formatEuroCents(Math.min(settlement.toReimburseCents, owedToMandatary))} à rembourser au mandataire`;
  }

  function invoicePaymentCell(invoice: Invoice) {
    const settlement = settlementOf(invoice);
    const remaining = settlement.remainingCents;
    const mandatary = mandataryStatus(settlement);
    return <>
      {remaining === 0 ? "Payée" : remaining === invoice.totalCents ? "Pas encore payée" : `Reste ${formatEuroCents(remaining)} à payer`}
      {mandatary && <><br />{mandatary}</>}
      <InvoicePayments invoiceId={invoice.id} workspaceId={workspaceId} busy={saving} run={run}
        payments={(paymentsByInvoice.get(invoice.id) ?? []).map(({ id, paymentId, occurredOn, amountCents, paidBy }) => ({
          id: paymentId ?? id, paidOn: occurredOn, amountCents, paidBy, readOnly: !selectedProject.can_edit || !paymentId,
        }))} />
      {selectedProject.can_edit
        ? <label className="checkbox-label"><input type="checkbox" checked={invoice.receipted} disabled={saving}
          aria-label={`Facture ${invoice.supplierName}${invoice.invoiceNumber ? ` ${invoice.invoiceNumber}` : ""} acquittée`}
          onChange={(event) => setReceipted(invoice, event.currentTarget.checked)} /> Facture acquittée</label>
        : invoice.receipted && <><br />Facture acquittée</>}
    </>;
  }

  return (
    <>
      <section className="ledger-panel" aria-labelledby="project-title">
        <h2 id="project-title">{selectedProject.name}</h2>
        <p>{buildingAddress(selectedBuilding)}{selectedProject.status === "closed" && <> <span className="status-badge">Clôturé</span></>}</p>
        <nav className="ledger-bar" aria-label="Rubriques du chantier">
          <a href="#debours-balance-title">Pot de débours</a>
          <a href="#project-invoices-title">Factures</a>
          <a href="#movements-title">Mouvements</a>
          <a href="#project-mandates-title">Mandats</a>
          {selectedProject.can_edit && <a href="#project-invitations-title">Accès</a>}
        </nav>
        {selectedProject.can_edit && <details>
          <summary>Renommer ou clôturer</summary>
          <form className="ledger-bar" key={`${selectedProject.name}-${selectedProject.status}`} onSubmit={saveProject}>
            <label>Nouveau nom<input name="name" defaultValue={selectedProject.name} required maxLength={200} /></label>
            <label>État<select name="status" defaultValue={selectedProject.status}><option value="active">En cours</option><option value="closed">Clôturé</option></select></label>
            <button disabled={saving}>Enregistrer le chantier</button>
          </form>
          <p>Un chantier clôturé reste consultable. Les formulaires d’ajout sont masqués jusqu’à sa réouverture.</p>
        </details>}
        <ProjectExportLink projectId={selectedProject.id} />
      </section>
      {error && <p role="alert" className="ledger-error">{error}</p>}
      {message && <p role="status">{message}</p>}
      {!detail && !error && <p role="status">Chargement du chantier.</p>}

      {detail && <>
        <PotOverview projectId={projectId} projectName={selectedProject.name} summary={detail.summary} mandates={mandatesLoaded ? mandates : null}
          payments={[...paymentsByInvoice.values()].flat()}
          unpaidCents={detail.allInvoices.reduce((total, invoice) => total + settlementOf(invoice).remainingCents, 0)}
          reimbursable={allocationChoices("reimbursement")}
          canEdit={selectedProject.can_edit} canAdd={canAdd} busy={saving} today={localToday()}
          feedback={potFeedback}
          onMovement={addPotMovement} onPaidByOwner={(invoiceId, paymentId) => changePayer(invoiceId, workspaceId, paymentId, "owner", run)} />

        {canAdd && <section className="ledger-panel" aria-labelledby="add-invoice-title">
          <h2 id="add-invoice-title">Ajouter une facture au chantier</h2>
          <p>Choisissez un ou plusieurs fichiers. Chaque facture a son formulaire, rempli par la lecture du fichier. Contrôlez-le avant d’enregistrer.</p>
          <DraftList picker={{ label: "Fichier facture (un ou plusieurs)", accept: "application/pdf,image/jpeg,image/png,image/webp" }} fromFile={(file) => file} title={(file) => file.name} onSaved={reloadDetail}>
            {(draft, slot) => <InvoiceDraftForm draft={draft} scope={scope} slot={slot} />}
          </DraftList>
        </section>}

        <section className="ledger-panel" aria-labelledby="project-invoices-title">
          <h2 id="project-invoices-title">Factures ({visibleInvoices.length}{visibleInvoices.length !== detail.invoiceCount ? ` / ${detail.invoiceCount}` : ""})</h2>
          <div className="ledger-bar" role="search" aria-label="Rechercher une facture ou une ligne">
            <label>Fournisseur, référence ou produit<input value={invoiceSearch} onChange={(event) => setInvoiceSearch(event.target.value)} placeholder="Ex. peinture, fournisseur, référence" /></label>
            <label>Montant min. (€)<input inputMode="decimal" value={invoiceMin} onChange={(event) => setInvoiceMin(event.target.value)} /></label>
            <label>Montant max. (€)<input inputMode="decimal" value={invoiceMax} onChange={(event) => setInvoiceMax(event.target.value)} /></label>
          </div>
          {visibleInvoices.length ? <div className="ledger-table" tabIndex={0} role="region" aria-labelledby="project-invoices-title"><table><thead><tr><th>Fournisseur</th><th>Référence</th><th>Date</th><th>Total</th><th>Paiement</th><th>Document et actions</th><th>Lignes reconnues</th></tr></thead><tbody>{visibleInvoices.map((invoice) => <tr key={invoice.id}>
            <td>{invoice.supplierName}</td><td>{invoice.invoiceNumber || "-"}</td><td>{invoice.invoiceDate ? frenchDate(invoice.invoiceDate) : "-"}</td><td>{formatEuroCents(invoice.totalCents)}</td>
            <td>{invoicePaymentCell(invoice)}</td>
            <td><a href={`/api/documents/${encodeURIComponent(invoice.documentId)}`} target="_blank" rel="noreferrer">Prévisualiser</a><br /><span>{invoice.extractionStatus === "confirmed" ? "Informations vérifiées" : "Informations à vérifier"}</span>{selectedProject.can_edit && <>{invoice.extractionStatus !== "confirmed" && <><br /><button type="button" className="secondary-button" disabled={saving} onClick={() => confirmInvoiceReview(invoice)}>Confirmer les informations affichées</button></>}<br /><button type="button" className="secondary-button" disabled={saving} onClick={() => deleteProjectInvoice(invoice)}>Supprimer la facture</button>
              <InvoiceCorrection invoice={invoice} lines={invoice.lineItems} workspaceId={workspaceId} aiAvailable={ai.available} busy={saving} run={run} />
              <InvoiceProjectChange invoiceId={invoice.id} workspaceId={workspaceId} projectId={selectedProject.id} linkedReimbursements={linkedReimbursements(invoice.id)} projects={projects.filter((item) => item.building_id === selectedProject.building_id && item.status === "active")} busy={saving} run={run} />
            </>}</td>
            <td><details><summary>{invoice.lineItems.length} ligne(s)</summary>
              {invoice.lineItems.length ? <div className="ledger-table" tabIndex={0} role="region" aria-label="Lignes reconnues de la facture"><table><thead><tr><th>Ligne</th><th>Désignation</th><th>Quantité</th><th>Prix unitaire</th><th>Total ligne</th><th>Base</th><th>Origine / confiance</th><th>Revue</th><th>Action</th></tr></thead><tbody>{invoice.lineItems.map((line) => <tr key={line.id}>
                <td>{line.lineNumber}{line.sourcePage ? ` · p. ${line.sourcePage}` : ""}</td><td>{line.description}</td>
                <td>{quantityLabel(line) || "-"}</td>
                <td>{line.unitPriceCents === null ? "-" : formatEuroCents(line.unitPriceCents)}</td>
                <td>{line.lineTotalCents === null ? "-" : formatEuroCents(line.lineTotalCents)}{lineAmountsDiffer(line) && <><br />{LINE_AMOUNTS_WARNING}</>}</td>
                <td>{basisLabel(line) || "à préciser"}</td>
                <td>{line.source === "native_pdf_text" ? "Texte PDF" : line.source === "local_ocr" ? "OCR local" : line.source === "litellm" ? "LiteLLM" : "Inconnu"}{line.confidence !== null ? ` · ${Math.round(Number(line.confidence) * 100)} %` : ""}</td>
                <td>{line.reviewStatus === "confirmed" ? "Confirmée" : line.reviewStatus === "excluded" ? "Exclue" : "À vérifier"}</td>
<td>{selectedProject.can_edit && <details><summary>Corriger</summary><form className="ledger-bar" onSubmit={saveInvoiceLine}>
<input type="hidden" name="invoiceId" value={invoice.id} /><input type="hidden" name="lineId" value={line.id} />
<label>Désignation<input name="description" defaultValue={line.description} required maxLength={500} /></label>
<label>Quantité<input name="quantity" inputMode="decimal" defaultValue={line.quantity ?? ""} /></label>
<label>Unité<input name="unit" defaultValue={line.unit ?? ""} maxLength={50} /></label>
<label>Prix unitaire (€)<input name="unitPrice" inputMode="decimal" defaultValue={centsInput(line.unitPriceCents)} /></label>
<label>Total ligne (€)<input name="lineTotal" inputMode="decimal" defaultValue={centsInput(line.lineTotalCents)} /></label>
<label>Base<select name="amountBasis" defaultValue={line.amountBasis}><option value="unknown">À préciser</option><option value="before_tax">HT</option><option value="after_tax">TTC</option></select></label>
<label>Taxe (%)<input name="taxRate" inputMode="decimal" defaultValue={line.taxRateBasisPoints === null ? "" : String(line.taxRateBasisPoints / 100)} /></label>
<label>Montant taxe (€)<input name="taxAmount" inputMode="decimal" defaultValue={centsInput(line.taxAmountCents)} /></label>
<label>Revue<select name="reviewStatus" defaultValue={line.reviewStatus}><option value="needs_review">À vérifier</option><option value="confirmed">Confirmer</option><option value="excluded">Exclure</option></select></label>
<button disabled={saving}>Enregistrer</button></form></details>}</td>
              </tr>)}</tbody></table></div> : <p>Aucune ligne extraite pour le moment.</p>}
              <LinesTotalCheck lines={invoice.lineItems} totalCents={invoice.totalCents} />
            </details></td>
          </tr>)}</tbody></table></div> : <p>{detail.invoiceCount ? "Aucune facture ne correspond à ces filtres." : "Aucune facture enregistrée pour ce chantier."}</p>}
          <p role="note">La confirmation porte sur le fournisseur, la référence, la date et le total affichés. Elle ne confirme pas les lignes reconnues. Les paiements enregistrés affectent le pot de débours ; confirmer les informations d’une facture ne crée ni ne modifie un paiement et ne change pas la trésorerie.</p>
        </section>

        {canAdd && <section className="ledger-panel" aria-labelledby="add-movement-title">
          <h2 id="add-movement-title">Ajouter un mouvement</h2>
          <DraftList<File | null> picker={{ label: "Justificatifs (un mouvement par fichier)", accept: "application/pdf,image/jpeg,image/png,image/webp" }} fromFile={(file) => file}
            empty={{ label: "Ajouter un mouvement sans justificatif", seed: null }} title={(proof) => proof?.name ?? "Mouvement sans justificatif"} onSaved={reloadDetail}>
            {(draft, slot) => <MovementDraftForm draft={draft} scope={scope} choices={allocationChoices} slot={slot} />}
          </DraftList>
        </section>}

        <section className="ledger-panel" aria-labelledby="movements-title">
          <h2 id="movements-title">Mouvements ({detail.movements.length})</h2>
          {detail.movements.length ? <div className="ledger-table" tabIndex={0} role="region" aria-labelledby="movements-title"><table><thead><tr><th>Date</th><th>Mouvement</th><th>Montant</th><th>Facture / justificatif</th><th>Note</th>{selectedProject.can_edit && <th>Action</th>}</tr></thead><tbody>{detail.movements.map((movement) => <tr key={movement.id}>
            <td>{frenchDate(movement.occurredOn)}</td><td>{movementLabel(movement.movementType)}{movement.paidInCash ? " · liquide" : ""}{movement.movementType === "supplier_payment" ? ` · payé par ${PAYERS[movement.paidBy ?? "other"]}` : ""}{movement.receivedBy ? ` · reçu par ${PAYERS[movement.receivedBy]}` : ""}{movement.movementType === "supplier_refund" && (movement.financialEntryId ? <span> · Inscrit au registre</span> : movement.invoiceId && selectedProject.can_edit ? <><span> · </span><button type="button" className="secondary-button" disabled={saving} onClick={() => reconcileHistoricalRefund(movement.id)}>Rapprocher au registre</button></> : movement.invoiceId ? <span> · À rapprocher par le propriétaire</span> : <span> · Facture à associer</span>)}</td><td>{formatEuroCents(movement.amountCents)}</td>
            <td>{movement.invoiceId ? `${movement.supplierName ?? "Facture"}${movement.invoiceNumber ? ` · ${movement.invoiceNumber}` : ""}` : "Sans facture liée"}<br /><span>{proofStatus(movement)}</span>{movement.movementType === "supplier_refund" && !movement.invoiceId && selectedProject.can_edit && <form className="ledger-bar" onSubmit={(event) => { event.preventDefault(); const invoiceId = String(new FormData(event.currentTarget).get("invoiceId") ?? ""); if (invoiceId) reconcileHistoricalRefund(movement.id, invoiceId); }}><label>Associer à la facture<select name="invoiceId" defaultValue="" required><option value="">Choisir une facture du chantier</option>{detail.allInvoices.map((invoice) => <option key={invoice.id} value={invoice.id}>{invoice.supplierName}{invoice.invoiceNumber ? ` · ${invoice.invoiceNumber}` : ""} · {formatEuroCents(invoice.totalCents)}</option>)}</select></label><button disabled={saving || detail.allInvoices.length === 0}>{saving ? "Rapprochement…" : "Associer et rapprocher"}</button></form>}{movement.evidenceDocumentId && <> · <a href={`/api/documents/${encodeURIComponent(movement.evidenceDocumentId)}`} target="_blank" rel="noreferrer">Justificatif</a></>}{movement.invoiceDocumentId && <> · <a href={`/api/documents/${encodeURIComponent(movement.invoiceDocumentId)}`} target="_blank" rel="noreferrer">Facture</a></>}{selectedProject.can_edit && !movement.paidInCash && <div className="ledger-bar"><form onSubmit={(event) => saveMovementEvidence(event)}><input type="hidden" name="movementId" value={movement.id} /><label>{movement.evidenceDocumentId ? "Remplacer le justificatif" : "Ajouter un justificatif"}<input name="evidenceFile" type="file" accept="application/pdf,image/jpeg,image/png,image/webp" required /></label><button disabled={saving}>{saving ? "Enregistrement…" : "Joindre"}</button></form>{movement.evidenceDocumentId && <button type="button" disabled={saving} onClick={() => removeMovementEvidence(movement.id)}>Retirer</button>}</div>}</td>
            <td>{movement.note || "—"}</td>
            {selectedProject.can_edit && <td><button type="button" className="secondary-button" disabled={saving} aria-label={`Annuler le mouvement de ${formatEuroCents(movement.amountCents)} du ${frenchDate(movement.occurredOn)}`} onClick={() => cancelMovement(movement)}>Annuler</button></td>}
          </tr>)}</tbody></table></div> : <p>Aucun mouvement enregistré pour ce chantier.</p>}
        </section>

        {!!detail.attachments?.length && <section className="ledger-panel" aria-labelledby="accounting-attachments">
            <h2 id="accounting-attachments">Justificatifs de la comptabilité</h2>
            <ul>{detail.attachments.map((file) => <li key={file.id}>
              <a href={`/api/documents/${encodeURIComponent(file.id)}`} target="_blank" rel="noreferrer">{file.filename}</a>
            </li>)}</ul>
        </section>}

        <section className="ledger-panel" aria-labelledby="project-mandates-title">
          <h2 id="project-mandates-title">Mandats de débours</h2>
          {selectedProject.can_edit && <button type="button" className="mandate-trash-toggle" aria-pressed={includeArchivedMandates} onClick={() => setIncludeArchivedMandates((visible) => !visible)}>{includeArchivedMandates ? "Masquer la corbeille" : "Afficher la corbeille"}</button>}
          {mandateFeedback && mandateFeedback.key !== "create" && mandateFeedback.key !== "import" && !mandates.some((item) => item.id === mandateFeedback.key) && <p role={mandateFeedback.kind === "error" ? "alert" : "status"} className={mandateFeedback.kind === "error" ? "ledger-error" : "mandate-feedback"}>{mandateFeedback.text}</p>}
          {canAdd && <details>
            <summary>Créer un brouillon de mandat</summary>
            <form key={`${selectedProject.id}-${profile?.displayName ?? ""}`} className="ledger-bar" onSubmit={createMandate}>
              <label>Titre<input name="title" defaultValue={`Mandat de débours - ${selectedProject.name}`} required maxLength={200} /></label>
              <label>Nom du mandant<input name="mandantName" defaultValue={profile?.displayName ?? ""} required maxLength={200} /></label>
              <label>E-mail du mandant<input name="mandantEmail" type="email" defaultValue={profile?.email ?? ""} required maxLength={320} /></label>
              <label>Adresse du mandant<input name="mandantAddress" defaultValue={profile ? [profile.addressLine1, profile.addressLine2, profile.postalCode && profile.locality ? `${profile.postalCode} ${profile.locality}` : profile.postalCode || profile.locality].filter(Boolean).join(", ") : ""} required maxLength={500} /></label>
              <label>Statut du mandant<select name="mandantStatus" value={mandantPartyStatus} onChange={(event) => setMandantPartyStatus(event.target.value as "individual" | "professional")}><option value="individual">Particulier</option><option value="professional">Professionnel</option></select></label>
              <label>Raison sociale du mandant<input name="mandantCompanyName" defaultValue={profile?.companyName ?? ""} maxLength={200} required={mandantPartyStatus === "professional"} /></label>
              <label>SIRET du mandant<input name="mandantSiret" defaultValue={profile?.siret ?? ""} inputMode="numeric" pattern="[0-9]{14}" maxLength={14} required={mandantPartyStatus === "professional"} /></label>
              <p role="note">Les champs préremplis sont modifiables. Si une partie est professionnelle, indiquez sa raison sociale et son SIRET.</p>
              <label>Nom du mandataire<input name="mandataireName" required maxLength={200} /></label>
              <label>E-mail du mandataire<input name="mandataireEmail" type="email" required maxLength={320} /></label>
              <label>Adresse du mandataire<input name="mandataireAddress" required maxLength={500} /></label>
              <label>Statut du mandataire<select name="mandataireStatus" value={mandatairePartyStatus} onChange={(event) => setMandatairePartyStatus(event.target.value as "individual" | "professional")}><option value="individual">Particulier</option><option value="professional">Professionnel</option></select></label>
              <label>Raison sociale du mandataire<input name="mandataireCompanyName" maxLength={200} required={mandatairePartyStatus === "professional"} /></label>
              <label>SIRET du mandataire<input name="mandataireSiret" inputMode="numeric" pattern="[0-9]{14}" maxLength={14} required={mandatairePartyStatus === "professional"} /></label>
              <label>Adresse du chantier<input name="address" defaultValue={buildingAddress(selectedBuilding)} required maxLength={500} /></label>
              <label>Objet des travaux<input name="purpose" required maxLength={1000} /></label>
              <label>Plafond d’achat TTC (€)<input name="amountLimit" inputMode="decimal" required /></label>
              <label>Matériaux / achats autorisés (une ligne par poste)<textarea name="materials" rows={4} maxLength={12000} required /></label>
              <label>Conditions du mandat<textarea name="terms" rows={7} maxLength={3000} defaultValue={"Le mandataire agit au nom et pour le compte du mandant et informe chaque fournisseur de cette qualité. Les factures d’achat sont établies au nom et à l’adresse du mandant ; une facture émise au nom du mandataire est exclue du présent décompte de débours.\n\nLe montant cumulé des achats ne peut dépasser le plafond TTC, frais inclus. Tout dépassement requiert l’accord écrit préalable du mandant.\n\nLe mandataire remet un décompte détaillé, les factures fournisseurs et les preuves de paiement. Seuls les montants effectivement réglés et justifiés sont remboursés, à l’euro près, sans marge, commission ni majoration. Les avances en attente de facture et les remboursements sont rapprochés séparément."} required /></label>
              <label>Début de validité<input name="effectiveOn" type="date" defaultValue={localToday()} required /></label>
              <label>Fin de validité<input name="expiresOn" type="date" required /></label>
              <button disabled={mandateBusyKeys.has("create")}>{mandateBusyKeys.has("create") ? "Enregistrement…" : "Enregistrer le brouillon"}</button>
            </form>
            {mandateFeedback?.key === "create" && <p role={mandateFeedback.kind === "error" ? "alert" : "status"} className={mandateFeedback.kind === "error" ? "ledger-error" : "mandate-feedback"}>{mandateFeedback.text}</p>}
            <p role="note">Le brouillon est verrouillé dès la première signature. Vérifiez les noms, e-mails, achats autorisés, plafond et conditions avant de le créer.</p>
          </details>}
          {canAdd && <details>
            <summary>Importer un mandat PDF déjà reçu</summary>
            <form className="ledger-bar" onSubmit={importMandate}>
              <label>Titre / repère<input name="title" required maxLength={200} placeholder="Ex. Mandat signé du 12/06/2026" /></label>
              <label>Fichier PDF<input name="file" type="file" accept="application/pdf,.pdf" required onChange={(event) => void reviewMandatePdf(event.currentTarget.files?.[0])} /></label>
              {mandateOcrBusy && <p role="status">{mandateOcrMessage || "Lecture OCR locale du PDF…"}</p>}
              {!mandateOcrBusy && mandateOcrMessage && <p role="note">{mandateOcrMessage}</p>}
              {mandateOcrProposal ? <>
                <label>Plafond TTC proposé par l’OCR local (€), modifiable<input name="amountLimit" inputMode="decimal" defaultValue={centsInput(mandateOcrProposal.amountCents)} /></label>
                <p role="note">Proposition non confirmée. Source : {mandateOcrProposal.source === "native_pdf_text" ? "texte PDF" : "OCR local Tesseract"}, page {mandateOcrProposal.page}. Vérifiez la ligne source avant import. Aucun envoi à LiteLLM.</p>
              </> : !mandateOcrBusy && <label>Plafond TTC facultatif (€)<input name="amountLimit" inputMode="decimal" /></label>}
              <p role="note">Le document est conservé comme pièce privée importée. L’application ne vérifie pas ses signatures et ne permet pas de le signer depuis ce parcours.</p>
              <button disabled={mandateBusyKeys.has("import")}>{mandateBusyKeys.has("import") ? "Import…" : "Importer le mandat"}</button>
            </form>
            {mandateFeedback?.key === "import" && <p role={mandateFeedback.kind === "error" ? "alert" : "status"} className={mandateFeedback.kind === "error" ? "ledger-error" : "mandate-feedback"}>{mandateFeedback.text}</p>}
          </details>}
          {mandateRows.length ? mandateRows.map((row) => row.kind === "heading" ? <h3 className="mandate-group-heading" key={`group-${row.title}`}>{row.title}</h3> : (() => { const mandate = row.mandate; return mandate.mandateData ? <details className="mandate-print" key={mandate.id}>
            <summary>{mandate.title} · {mandateStatusLabel(mandate)} · {mandate.signatures.length}/2 signatures</summary>
            <article>
              <h3>Mandat spécial de débours</h3>
              <p><strong>Mandant :</strong> {mandate.mandateData.parties.mandant.name} — {mandate.mandateData.parties.mandant.email} — {mandate.mandateData.parties.mandant.address}</p>
              {mandate.mandateData.parties.mandant.partyStatus === "professional" && <p><strong>Raison sociale / SIRET :</strong> {mandate.mandateData.parties.mandant.companyName} — {mandate.mandateData.parties.mandant.siret}</p>}
              <p><strong>Mandataire :</strong> {mandate.mandateData.parties.mandataire.name} — {mandate.mandateData.parties.mandataire.email} — {mandate.mandateData.parties.mandataire.address}</p>
              {mandate.mandateData.parties.mandataire.partyStatus === "professional" && <p><strong>Raison sociale / SIRET :</strong> {mandate.mandateData.parties.mandataire.companyName} — {mandate.mandateData.parties.mandataire.siret}</p>}
              <p><strong>Chantier :</strong> {mandate.mandateData.project.address}</p>
              <p><strong>Objet :</strong> {mandate.mandateData.project.purpose}</p>
              <p><strong>Plafond TTC :</strong> {mandate.mandateData.amountLimitCents === null ? "Non renseigné" : formatEuroCents(mandate.mandateData.amountLimitCents)}</p>
              <p><strong>Achats autorisés :</strong></p>
              <ul>{mandate.mandateData.authorizedMaterials.map((item, index) => <li key={`${index}-${item}`}>{item}</li>)}</ul>
              <p><strong>Conditions :</strong> {mandate.mandateData.terms}</p>
              <p><strong>Validité :</strong> du {mandate.mandateData.effectiveOn} au {mandate.mandateData.expiresOn}</p>
              <h4>Signatures électroniques</h4>
              {(["mandant", "mandataire"] as const).map((role) => {
                const signature = mandate.signatures.find((item) => item.partyRole === role);
                return <div key={role}><p><strong>{role} :</strong> {signature ? `${signature.signerName} (${signature.signerEmail}), le ${new Date(signature.signedAt).toLocaleString("fr-FR")}` : "En attente"}</p>{signature?.signatureImageDocumentId && <Image className="mandate-signature-image" src={`/api/documents/${encodeURIComponent(signature.signatureImageDocumentId)}`} alt={`Image de signature de ${role}`} width={192} height={80} unoptimized />}</div>;
              })}
              <small>Empreinte du contenu signé (SHA-256) : {mandate.contentSha256}</small>
            </article>
            <a className="ledger-link" href={`/api/projects/${encodeURIComponent(selectedProject.id)}/mandates/${encodeURIComponent(mandate.id)}/pdf?inline=1`} target="_blank" rel="noreferrer">Ouvrir / imprimer le PDF versionné</a>
            <a className="ledger-link" href={`/api/projects/${encodeURIComponent(selectedProject.id)}/mandates/${encodeURIComponent(mandate.id)}/pdf`}>Télécharger le PDF versionné</a>
            {selectedProject.can_edit && (mandate.status === "draft" || mandate.status === "to_sign") && mandate.signatures.length === 0 && !mandate.archivedAt && <details className="mandate-editor" key={`${mandate.id}-${mandate.contentSha256 ?? ""}`}>
              <summary>Modifier le mandat</summary>
              <form className="ledger-bar" onSubmit={(event) => void editMandate(event, mandate)}>
                <label>Titre<input name="title" defaultValue={mandate.title} required maxLength={200} /></label>
                {(["mandant", "mandataire"] as const).map((role) => {
                  const party = mandate.mandateData!.parties[role];
                  return <fieldset className="mandate-party-fields" key={role}>
                    <legend>{role === "mandant" ? "Mandant" : "Mandataire"}</legend>
                    <label>Nom<input name={`${role}Name`} defaultValue={party.name} required maxLength={200} /></label>
                    <label>E-mail<input name={`${role}Email`} type="email" defaultValue={party.email} required maxLength={320} /></label>
                    <label>Adresse<input name={`${role}Address`} defaultValue={party.address} required maxLength={500} /></label>
                    <label>Statut<select name={`${role}Status`} defaultValue={party.partyStatus ?? "individual"}><option value="individual">Particulier</option><option value="professional">Professionnel</option></select></label>
                    <label>Raison sociale<input name={`${role}CompanyName`} defaultValue={party.companyName ?? ""} maxLength={200} required={party.partyStatus === "professional"} /></label>
                    <label>SIRET<input name={`${role}Siret`} defaultValue={party.siret ?? ""} inputMode="numeric" pattern="[0-9]{14}" maxLength={14} required={party.partyStatus === "professional"} /></label>
                  </fieldset>;
                })}
                <label>Adresse du chantier<input name="address" defaultValue={mandate.mandateData.project.address} required maxLength={500} /></label>
                <label>Objet des travaux<input name="purpose" defaultValue={mandate.mandateData.project.purpose} required maxLength={1000} /></label>
                <label>Plafond d’achat TTC (€)<input name="amountLimit" inputMode="decimal" defaultValue={centsInput(mandate.mandateData.amountLimitCents)} required /></label>
                <label>Achats autorisés (une ligne par poste)<textarea name="materials" rows={4} defaultValue={mandate.mandateData.authorizedMaterials.join("\n")} maxLength={12000} required /></label>
                <label>Conditions du mandat<textarea name="terms" rows={7} defaultValue={mandate.mandateData.terms} maxLength={3000} required /></label>
                <label>Début de validité<input name="effectiveOn" type="date" defaultValue={mandate.mandateData.effectiveOn} required /></label>
                <label>Fin de validité<input name="expiresOn" type="date" defaultValue={mandate.mandateData.expiresOn} required /></label>
                <button disabled={mandateBusyKeys.has(mandate.id)}>{mandateBusyKeys.has(mandate.id) ? "Enregistrement…" : "Enregistrer les modifications"}</button>
              </form>
            </details>}
            {mandate.status === "draft" && selectedProject.can_edit && <button type="button" disabled={mandateBusyKeys.has(mandate.id)} onClick={() => void updateMandate(mandate, "ready_to_sign")}>{mandateBusyKeys.has(mandate.id) ? "Mise à jour…" : "Préparer à la signature"}</button>}
            {mandate.yourPartyRole && mandate.status === "to_sign" && !mandate.archivedAt && !mandate.signatures.some((signature) => signature.partyRole === mandate.yourPartyRole) && <form className="ledger-bar" onSubmit={(event) => void signMandate(event, mandate)}>
              <label>Nom affiché pour la signature<input name="signerName" defaultValue={mandate.mandateData.parties[mandate.yourPartyRole].name} required maxLength={200} /></label>
              {profile?.signatureImageAvailable && <label className="checkbox-label"><input name="useSavedSignature" type="checkbox" checked={Boolean(useSavedMandateSignature[mandate.id])} onChange={(event) => { const checked = event.currentTarget.checked; setUseSavedMandateSignature((current) => ({ ...current, [mandate.id]: checked })); }} /> Utiliser l’image personnelle enregistrée dans mon profil pour ce mandat</label>}
              <label>Image ponctuelle de signature (facultative)<input name="signatureImage" type="file" accept="image/jpeg,image/png,image/webp" disabled={Boolean(useSavedMandateSignature[mandate.id])} /></label>
              <p role="note">L’image est uniquement visuelle. Vous devez toujours confirmer votre consentement pour signer.</p>
              <label className="checkbox-label"><input type="checkbox" name="consent" required /> J’ai lu le mandat, j’en accepte les conditions et je souhaite le signer électroniquement.</label>
              <button disabled={mandateBusyKeys.has(mandate.id)}>{mandateBusyKeys.has(mandate.id) ? "Signature…" : "Signer ce mandat"}</button>
            </form>}
            {selectedProject.can_edit && <button type="button" className="secondary-button" disabled={mandateBusyKeys.has(mandate.id)} onClick={() => void updateMandate(mandate, mandate.archivedAt ? "restore" : "archive")}>{mandateBusyKeys.has(mandate.id) ? "Mise à jour…" : mandate.archivedAt ? "Restaurer depuis la corbeille" : "Mettre à la corbeille"}</button>}
            {mandateFeedback?.key === mandate.id && <p role={mandateFeedback.kind === "error" ? "alert" : "status"} className={mandateFeedback.kind === "error" ? "ledger-error" : "mandate-feedback"}>{mandateFeedback.text}</p>}
          </details> : <details className="mandate-print" key={mandate.id}>
            <summary>{mandate.title} · {mandateStatusLabel(mandate)}{mandate.createdAt ? ` · ${new Date(mandate.createdAt).toLocaleDateString("fr-FR")}` : ""}</summary>
            <p>Document d’origine : {mandate.originalFilename ?? "PDF du mandat"}. Il est conservé comme document importé, sans validation automatique de son contenu ou de ses signatures.</p>
            {mandate.amountLimitCents && <p><strong>Plafond TTC :</strong> {formatEuroCents(mandate.amountLimitCents)} · {mandate.amountLimitReviewStatus === "confirmed" ? "vérifié manuellement" : "proposition OCR à vérifier"}</p>}
            {mandate.amountLimitEvidence && <p><strong>Extrait source OCR :</strong> {mandate.amountLimitEvidence}</p>}
            {mandate.amountLimitReviewStatus !== "confirmed" && selectedProject.can_edit && !mandate.archivedAt && <form className="ledger-bar" onSubmit={(event) => { event.preventDefault(); try { const amount = parseMandateAmountEdit(String(new FormData(event.currentTarget).get("reviewedAmount") ?? "")); if (!amount) throw new Error(); void updateMandate(mandate, "review_amount", amount); } catch { setMandateFeedback({ key: mandate.id, kind: "error", text: "Saisissez un plafond positif avant validation." }); } }}>
              <label>Vérifier / corriger le plafond (€)<input name="reviewedAmount" inputMode="decimal" defaultValue={centsInput(mandate.amountLimitCents ?? null)} required /></label>
              <button disabled={mandateBusyKeys.has(mandate.id)}>{mandateBusyKeys.has(mandate.id) ? "Validation…" : "Confirmer le montant vérifié"}</button>
            </form>}
            <a className="ledger-link" href={`/api/projects/${encodeURIComponent(selectedProject.id)}/mandates/${encodeURIComponent(mandate.id)}/pdf?inline=1`} target="_blank" rel="noreferrer">Ouvrir le PDF importé</a>
            <a className="ledger-link" href={`/api/projects/${encodeURIComponent(selectedProject.id)}/mandates/${encodeURIComponent(mandate.id)}/pdf`}>Télécharger le PDF importé</a>
            {selectedProject.can_edit && <button type="button" className="secondary-button" disabled={mandateBusyKeys.has(mandate.id)} onClick={() => void updateMandate(mandate, mandate.archivedAt ? "restore" : "archive")}>{mandateBusyKeys.has(mandate.id) ? "Mise à jour…" : mandate.archivedAt ? "Restaurer depuis la corbeille" : "Mettre à la corbeille"}</button>}
            {mandateFeedback?.key === mandate.id && <p role={mandateFeedback.kind === "error" ? "alert" : "status"} className={mandateFeedback.kind === "error" ? "ledger-error" : "mandate-feedback"}>{mandateFeedback.text}</p>}
          </details>; })()) : <p>Aucun mandat enregistré pour ce chantier.</p>}
          <p role="note">La signature enregistrée est liée au compte authentifié, à l’horodatage et à l’empreinte du contenu. Une image de signature est uniquement un élément visuel. Cette fonction ne fournit pas de signature électronique qualifiée. L’impression PDF passe par la fonction d’impression du navigateur.</p>
        </section>

        {selectedProject.can_edit && <section className="ledger-panel" aria-labelledby="project-invitations-title">
          <h2 id="project-invitations-title">Accès invités à ce chantier</h2>
          <form className="ledger-bar" onSubmit={(event) => { event.preventDefault(); void invite(inviteEmail, false); }}>
            <label>Adresse e-mail<input type="email" value={inviteEmail} onChange={(event) => setInviteEmail(event.target.value)} required maxLength={320} /></label>
            <button disabled={saving || !inviteEmail.trim()}>{saving ? "Création…" : "Créer une invitation"}</button>
          </form>
          <p role="note">L’adresse doit aussi être autorisée dans la politique Cloudflare Access du site. L’invité ne verra que ce chantier et y disposera d’un accès en lecture seule. <a href="/administration">Gérer tous les utilisateurs</a></p>
          {createdInvitation && <InvitationLink key={createdInvitation.invitationUrl} invitation={createdInvitation} projectName={selectedProject.name} />}
          {projectInvitations.length ? <ul>{projectInvitations.map((invitation) => <li key={invitation.id}>
            {invitation.email} — {invitation.status === "accepted" && !invitation.userId ? "Accès retiré" : INVITATION_LABELS[invitation.status]}
            {invitation.status !== "accepted" && <>
              {" "}<button type="button" className="secondary-button" disabled={saving} onClick={() => void invite(invitation.email, true)}>Renouveler</button>
              {invitation.status !== "revoked" && <>{" "}<button type="button" className="secondary-button" disabled={saving} onClick={() => void revokeProjectInvitation(invitation.id)}>Révoquer</button></>}
            </>}
            {invitation.status === "accepted" && invitation.userId && <button type="button" disabled={saving} onClick={() => void revokeProjectMember(invitation.userId!)}>Retirer l&apos;accès</button>}
          </li>)}</ul> : <p>Aucune invitation créée pour ce chantier.</p>}
        </section>}

        <details className="ledger-panel">
          <summary>Repères fiscaux officiels — chaque facture reste à qualifier</summary>
          <ul>
            <li>En régime réel, les charges déduites doivent notamment se rapporter à un bien relevant des revenus fonciers, être engagées pour acquérir ou conserver le revenu, effectivement supportées par le propriétaire, payées pendant l&apos;année concernée et justifiées. Conserver mandat, facture fournisseur, preuve de paiement et rapprochement du pot.</li>
            <li>Pour un logement qui n&apos;est pas encore loué, l&apos;administration indique que les dépenses payées avant la location peuvent être déclarées sous conditions : annoncer clairement l&apos;intention de location nue après travaux, louer après achèvement ou pouvoir prouver les démarches de recherche. Une absence de location effective peut entraîner une remise en cause ultérieure</li>
            <li>Les remboursements de dépenses engagées par un mandataire sont un sujet distinct de déductibilité des revenus fonciers. L&apos;exclusion de la base TVA pour les débours dépend notamment du mandat préalable, de l&apos;action au nom et pour le compte du mandant, de la reddition de compte précise, de comptes de passage et des justificatifs exacts. La présence d&apos;un mandat ne suffit donc pas à qualifier chaque dépense</li>
          </ul>
          <p>Le registre de débours rapproche les flux et n&apos;attribue aucun statut fiscal automatique.</p>
          <p><a href="https://www.impots.gouv.fr/particulier/questions/puis-je-deduire-les-travaux-effectues-dans-un-logement-qui-nest-pas-encore-en" target="_blank" rel="noreferrer">Impots.gouv.fr — travaux avant location</a> · <a href="https://bofip.impots.gouv.fr/bofip/3974-PGP.html/identifiant%3DBOI-RFPI-DECLA-20-20191113" target="_blank" rel="noreferrer">BOFiP — conditions des charges au régime réel</a> · <a href="https://bofip.impots.gouv.fr/bofip/1476-PGP.html/identifiant%3DBOI-TVA-BASE-10-20-40-30-20241009" target="_blank" rel="noreferrer">BOFiP — conditions TVA des débours</a></p>
        </details>
      </>}
    </>
  );
}
