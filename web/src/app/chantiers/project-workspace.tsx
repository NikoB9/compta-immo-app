"use client";

import { useEffect, useRef, useState } from "react";
import { useRefreshOnReturn } from "../use-refresh-on-return";
import type { FormEvent } from "react";
import Image from "next/image";
import Link from "next/link";
import { formatEuroCents, parseEuroToCents } from "../../../../packages/domain/src/money.js";
import { extractInvoiceLocally, extractInvoiceWithLiteLLM, extractMandateAmountProposal, invoiceOcrNeedsSecondPass, parseMandateAmountEdit, type InvoiceOcrResult, type MandateAmountProposal } from "./invoice-ocr";

type Session = {
  workspaces: Array<{ workspace_id: string; workspace_name: string; role: "owner" | "administrator" }>;
  projects: Array<{ project_id: string; workspace_id: string; project_name: string; status: string }>;
  buildings: Array<{ workspace_id: string; building_id: string; building_label: string; active: boolean; address_line1: string; address_line2: string | null; postal_code: string; locality: string }>;
};
type ReusableProfile = {
  displayName: string; email: string; addressLine1: string | null; addressLine2: string | null;
  postalCode: string | null; locality: string | null; countryCode: string;
  partyStatus: "individual" | "professional"; companyName: string | null; siret: string | null;
  signatureImageAvailable?: boolean; signatureImageUpdatedAt?: string | null;
};
type Project = { id: string; workspace_id: string; building_id: string; name: string; status: string; can_edit: boolean };
type InvoiceLine = { id: string; lineNumber: number; description: string; quantity: string | null; unit: string | null; unitPriceCents: number | null; amountBasis: "before_tax" | "after_tax" | "unknown"; taxRateBasisPoints: number | null; taxAmountCents: number | null; lineTotalCents: number | null; sourcePage: number | null; confidence: string | null; source: "native_pdf_text" | "local_ocr" | "litellm" | null; reviewStatus: "needs_review" | "confirmed" | "excluded" };
type Invoice = { id: string; supplierName: string; invoiceNumber: string | null; invoiceDate: string | null; totalCents: number; documentId: string; extractionStatus: "needs_review" | "confirmed"; lineItems: InvoiceLine[] };
type Movement = {
  id: string; movementType: string; occurredOn: string; amountCents: number; invoiceId: string | null;
  evidenceDocumentId: string | null; paidInCash: boolean; note: string | null; supplierName: string | null;
  invoiceNumber: string | null; invoiceTotalCents: number | null; invoiceDocumentId: string | null;
  financialEntryId: string | null;
  paidBy: "owner" | "mandatary" | "other";
  receivedBy: "owner" | "mandatary" | "other" | null;
};
type ProjectInvitation = { id: string; email: string; expiresAt: string; acceptedAt: string | null; createdAt: string; userId: string | null };
type Mandate = {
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
  allInvoices: Array<Pick<Invoice, "id" | "supplierName" | "invoiceNumber" | "invoiceDate" | "totalCents" | "documentId">>;
  attachments?: Array<{ id: string; filename: string }>;
  invoiceCount: number;
  movements: Movement[];
  summary: Record<string, number>;
};

function projectDetailUrl(projectId: string, search: string, min: string, max: string) {
  const params = new URLSearchParams();
  if (search.trim()) params.set("q", search.trim());
  if (min.trim()) params.set("min", min.trim());
  if (max.trim()) params.set("max", max.trim());
  const suffix = params.toString();
  return `/api/projects/${encodeURIComponent(projectId)}/debours${suffix ? `?${suffix}` : ""}`;
}

async function jsonRequest(url: string, method = "GET", body?: unknown) {
  const multipart = body instanceof FormData;
  const response = await fetch(url, {
    method,
    headers: body === undefined || multipart ? undefined : { "Content-Type": "application/json" },
    body: body === undefined ? undefined : multipart ? body : JSON.stringify(body),
    cache: "no-store",
  });
  const result = await response.json();
  if (!response.ok) throw new Error(result.error || "La requête n’a pas abouti.");
  return result;
}

function localToday() {
  const date = new Date();
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
}

function buildingAddress(building: Session["buildings"][number] | undefined) {
  if (!building) return "";
  return [building.address_line1, building.address_line2, `${building.postal_code} ${building.locality}`].filter(Boolean).join(", ");
}

function centsInput(value: number | null) {
  return value === null ? "" : `${Math.floor(value / 100)},${String(value % 100).padStart(2, "0")}`;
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

function movementLabel(type: string) {
  return ({
    advance: "Avance vers le mandataire",
    reimbursement: "Remboursement au mandataire",
    supplier_payment: "Paiement fournisseur",
    supplier_refund: "Remboursement fournisseur",
    return: "Restitution au propriétaire",
  } as Record<string, string>)[type] ?? type;
}

export default function ProjectWorkspace() {
  const [session, setSession] = useState<Session | null>(null);
  const [profile, setProfile] = useState<ReusableProfile | null>(null);
  const [profileLoaded, setProfileLoaded] = useState(false);
  const [mandantPartyStatus, setMandantPartyStatus] = useState<"individual" | "professional">("individual");
  const [mandatairePartyStatus, setMandatairePartyStatus] = useState<"individual" | "professional">("individual");
  const [useSavedMandateSignature, setUseSavedMandateSignature] = useState<Record<string, boolean>>({});
  const [workspaceId, setWorkspaceId] = useState("");
  const [projects, setProjects] = useState<Project[]>([]);
  const [projectId, setProjectId] = useState("");
  const revision = useRefreshOnReturn();
  const [detail, setDetail] = useState<Detail | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [movementMessage, setMovementMessage] = useState("");
  const [movementError, setMovementError] = useState("");
  const [invoiceSearch, setInvoiceSearch] = useState("");
  const [invoiceMin, setInvoiceMin] = useState("");
  const [invoiceMax, setInvoiceMax] = useState("");
  const [invoiceOcr, setInvoiceOcr] = useState<InvoiceOcrResult | null>(null);
  const [selectedInvoiceFile, setSelectedInvoiceFile] = useState<File | null>(null);
  const [ocrProgress, setOcrProgress] = useState("");
  const [ocrBusy, setOcrBusy] = useState(false);
  const [invoiceFields, setInvoiceFields] = useState({ supplier: "", invoiceNumber: "", invoiceDate: "", total: "" });
  const [movementType, setMovementType] = useState("advance");
  const [movementInvoiceId, setMovementInvoiceId] = useState("");
  const [projectInvitations, setProjectInvitations] = useState<ProjectInvitation[]>([]);
  const [inviteEmail, setInviteEmail] = useState("");
  const [createdInvitationUrl, setCreatedInvitationUrl] = useState("");
  const [createdInvitationEmail, setCreatedInvitationEmail] = useState("");
  const [mandates, setMandates] = useState<Mandate[]>([]);
  const [mandateBusyKeys, setMandateBusyKeys] = useState<Set<string>>(() => new Set());
  const [mandateFeedback, setMandateFeedback] = useState<{ key: string; kind: "success" | "error"; text: string } | null>(null);
  const [includeArchivedMandates, setIncludeArchivedMandates] = useState(false);
  const [mandateOcrProposal, setMandateOcrProposal] = useState<MandateAmountProposal | null>(null);
  const [mandateOcrBusy, setMandateOcrBusy] = useState(false);
  const [mandateOcrMessage, setMandateOcrMessage] = useState("");
  const projectMovementAttempt = useRef<{ fingerprint: string; key: string; evidenceDocumentId: string | null } | null>(null);
  const projectInvoiceAttempt = useRef<{ fingerprint: string; key: string; documentId: string | null } | null>(null);
  const workspaceBuildings = session?.buildings.filter((building) => building.workspace_id === workspaceId && building.active) ?? [];
  const selectedProject = projects.find((project) => project.id === projectId);
  const visibleInvoices = detail?.invoices ?? [];
  const selectedBuilding = session?.buildings.find((building) => building.building_id === selectedProject?.building_id);

  useEffect(() => {
    let active = true;
    jsonRequest("/api/auth/session").then((result: Session) => {
      if (!active) return;
      setSession(result);
      const requested = new URLSearchParams(window.location.search).get("projectId");
      const workspace = result.projects.find((item) => item.project_id === requested)?.workspace_id;
      setWorkspaceId(result.workspaces.find((item) => item.workspace_id === workspace)?.workspace_id ?? result.workspaces[0]?.workspace_id ?? "");
    }).catch((cause: unknown) => {
      if (active) setError(cause instanceof Error ? cause.message : "Session indisponible.");
    }).finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, []);

  useEffect(() => {
    let active = true;
    jsonRequest("/api/profile").then((result: ReusableProfile) => {
      if (active) {
        setProfile(result);
        setMandantPartyStatus(result.partyStatus);
      }
    }).catch((cause: unknown) => {
      if (active) setError(cause instanceof Error ? cause.message : "Profil indisponible.");
    }).finally(() => { if (active) setProfileLoaded(true); });
    return () => { active = false; };
  }, []);

  useEffect(() => {
    if (!workspaceId && !session?.projects.length) return;
    let active = true;
    const projectsUrl = workspaceId ? `/api/projects?workspaceId=${encodeURIComponent(workspaceId)}` : "/api/projects";
    jsonRequest(projectsUrl).then((result: Project[]) => {
      if (!active) return;
      setProjects(result);
      const requested = new URLSearchParams(window.location.search).get("projectId");
      setProjectId((current) => result.some((project) => project.id === current) ? current
        : result.find((project) => project.id === requested)?.id ?? result[0]?.id ?? "");
    }).catch((cause: unknown) => {
      if (active) setError(cause instanceof Error ? cause.message : "Chantiers indisponibles.");
    }).finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [workspaceId, session]);

  useEffect(() => {
    if (!projectId) return;
    let active = true;
    const timer = setTimeout(() => {
      jsonRequest(projectDetailUrl(projectId, invoiceSearch, invoiceMin, invoiceMax)).then((result: Detail) => {
        if (active) { setDetail(result); setError(""); }
      }).catch((cause: unknown) => {
        if (active) setError(cause instanceof Error ? cause.message : "Débours indisponibles.");
      });
    }, 250);
    return () => { active = false; clearTimeout(timer); };
  }, [projectId, invoiceSearch, invoiceMin, invoiceMax, revision]);

  useEffect(() => {
    if (!projectId || !selectedProject?.can_edit) return;
    let active = true;
    jsonRequest(`/api/projects/${encodeURIComponent(projectId)}/invitations`).then((result: { invitations: ProjectInvitation[] }) => {
      if (active) setProjectInvitations(result.invitations);
    }).catch((cause: unknown) => {
      if (active) setError(cause instanceof Error ? cause.message : "Invitations indisponibles.");
    });
    return () => { active = false; };
  }, [projectId, selectedProject?.can_edit]);

  useEffect(() => {
    if (!projectId) return;
    let active = true;
    jsonRequest(`/api/projects/${encodeURIComponent(projectId)}/mandates${includeArchivedMandates && selectedProject?.can_edit ? "?includeArchived=1" : ""}`).then((result: Mandate[]) => {
      if (active) setMandates(result);
    }).catch((cause) => {
      if (active) setError(cause instanceof Error ? cause.message : "Mandats indisponibles.");
    });
    return () => { active = false; };
  }, [projectId, includeArchivedMandates, selectedProject?.can_edit]);

  async function createProject(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const data = new FormData(form);
    setSaving(true); setError(""); setMessage("");
    try {
      const created = await jsonRequest("/api/projects", "POST", {
        workspaceId,
        buildingId: String(data.get("buildingId")),
        name: String(data.get("name")),
      }) as Project;
      setProjects((current) => [created, ...current]);
      setProjectId(created.id);
      form.reset();
      setMessage("Chantier créé.");
    } catch (cause) { setError(cause instanceof Error ? cause.message : "Création impossible."); }
    finally { setSaving(false); }
  }

  async function uploadToProject(file: File) {
    if (!selectedProject || !workspaceId) throw new Error("Sélectionnez un chantier.");
    const response = await fetch("/api/documents", {
      method: "POST",
      headers: {
        "Content-Type": file.type || "application/octet-stream",
        "x-workspace-id": workspaceId,
        "x-project-id": selectedProject.id,
        "x-document-filename": encodeURIComponent(file.name),
      },
      body: file,
      cache: "no-store",
    });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || "Le document n’a pas été ajouté.");
    return result.id as string;
  }

  async function createInvoice(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!selectedProject) return;
    const form = event.currentTarget;
    const data = new FormData(form);
    const file = data.get("invoiceFile");
    if (!(file instanceof File) || !file.size) { setError("Choisissez le fichier de la facture."); return; }
    let totalCents: number;
    try { totalCents = parseEuroToCents(String(data.get("total"))); if (totalCents <= 0) throw new RangeError(); }
    catch { setError("Saisissez le montant positif de la facture, avec deux décimales au maximum."); return; }
    const invoiceInput = {
      projectId: selectedProject.id,
      supplierName: invoiceFields.supplier.trim(),
      invoiceNumber: invoiceFields.invoiceNumber.trim(),
      invoiceDate: invoiceFields.invoiceDate,
      totalCents,
      file: { name: file.name, size: file.size, lastModified: file.lastModified, type: file.type },
    };
    const fingerprint = JSON.stringify(invoiceInput);
    const storageKey = `compta:project-invoice:${selectedProject.id}`;
    if (!projectInvoiceAttempt.current) {
      try {
        const saved = sessionStorage.getItem(storageKey);
        if (saved) projectInvoiceAttempt.current = JSON.parse(saved) as { fingerprint: string; key: string; documentId: string | null };
      } catch { /* Storage can be disabled; the in-memory key still protects immediate retries. */ }
    }
    if (!projectInvoiceAttempt.current || projectInvoiceAttempt.current.fingerprint !== fingerprint) {
      projectInvoiceAttempt.current = { fingerprint, key: crypto.randomUUID(), documentId: null };
    }
    const attempt = projectInvoiceAttempt.current;
    try { sessionStorage.setItem(storageKey, JSON.stringify(attempt)); } catch { /* The request still uses its in-memory key. */ }
    setSaving(true); setError(""); setMessage("");
    try {
      let documentId = attempt.documentId;
      if (!documentId) {
        documentId = await uploadToProject(file);
        attempt.documentId = documentId;
        try { sessionStorage.setItem(storageKey, JSON.stringify(attempt)); } catch { /* Keep the uploaded document attached to this attempt in memory. */ }
      }
      const invoice = await jsonRequest(`/api/projects/${encodeURIComponent(selectedProject.id)}/invoices`, "POST", {
        supplierName: invoiceInput.supplierName,
        invoiceNumber: invoiceInput.invoiceNumber,
        invoiceDate: invoiceInput.invoiceDate,
        totalCents,
        documentId,
        idempotencyKey: attempt.key,
      }) as { id: string };
      if (invoiceOcr) {
        await jsonRequest(`/api/projects/${encodeURIComponent(selectedProject.id)}/invoices/${encodeURIComponent(invoice.id)}/ocr`, "POST", {
          engine: invoiceOcr.engine,
          engineVersion: invoiceOcr.engineVersion,
          recognizedText: invoiceOcr.recognizedText,
          pageCount: invoiceOcr.pages.length,
          lines: invoiceOcr.lines.slice(0, 200),
          extractedFields: {
            supplierName: invoiceOcr.supplierName,
            invoiceNumber: invoiceOcr.invoiceNumber,
            invoiceDate: invoiceOcr.invoiceDate,
            totalCents: invoiceOcr.totalCents,
          },
          reviewedFields: {
            supplierName: invoiceFields.supplier,
            invoiceNumber: invoiceFields.invoiceNumber,
            invoiceDate: invoiceFields.invoiceDate,
            totalCents,
          },
        });
      }
      setDetail(await jsonRequest(projectDetailUrl(selectedProject.id, invoiceSearch, invoiceMin, invoiceMax)));
      projectInvoiceAttempt.current = null;
      try { sessionStorage.removeItem(storageKey); } catch { /* Ignore unavailable browser storage. */ }
      form.reset();
      setInvoiceFields({ supplier: "", invoiceNumber: "", invoiceDate: "", total: "" });
      setInvoiceOcr(null);
      setMessage("Facture enregistree. Verifiez les donnees et les lignes proposees avant de les confirmer.");
    } catch (cause) { setError(cause instanceof Error ? cause.message : "Enregistrement de la facture impossible."); }
    finally { setSaving(false); }
  }

  async function readInvoiceFile(file: File | null) {
    setSelectedInvoiceFile(file);
    setInvoiceOcr(null);
    if (!file) return;
    setOcrBusy(true); setError(""); setMessage(""); setOcrProgress("Préparation de l’OCR local…");
    try {
      const result = await extractInvoiceLocally(file, setOcrProgress);
      setInvoiceOcr(result);
      setInvoiceFields((current) => ({
        supplier: current.supplier || result.supplierName,
        invoiceNumber: current.invoiceNumber || result.invoiceNumber,
        invoiceDate: current.invoiceDate || result.invoiceDate,
        total: current.total || (result.totalCents === null ? "" : `${Math.floor(result.totalCents / 100)},${String(result.totalCents % 100).padStart(2, "0")}`),
      }));
      setMessage(`OCR exécuté sur cet appareil. ${result.lines.length} ligne(s) produit/prestation détectée(s), à contrôler.`);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "L’OCR local n’a pas pu lire ce fichier.");
    } finally { setOcrBusy(false); setOcrProgress(""); }
  }

  async function retryInvoiceWithLiteLLM() {
    if (!selectedInvoiceFile || !workspaceId) return;
    setOcrBusy(true); setOcrProgress("Envoi explicite des pages au service LiteLLM configuré…"); setError(""); setMessage("");
    try {
      const result = await extractInvoiceWithLiteLLM(selectedInvoiceFile, workspaceId);
      const previous = invoiceOcr;
      const previousTotal = previous?.totalCents == null ? "" : `${Math.floor(previous.totalCents / 100)},${String(previous.totalCents % 100).padStart(2, "0")}`;
      const remoteTotal = result.totalCents === null ? "" : `${Math.floor(result.totalCents / 100)},${String(result.totalCents % 100).padStart(2, "0")}`;
      setInvoiceOcr(result);
      setInvoiceFields((current) => ({
        supplier: !current.supplier || current.supplier === previous?.supplierName ? result.supplierName || current.supplier : current.supplier,
        invoiceNumber: !current.invoiceNumber || current.invoiceNumber === previous?.invoiceNumber ? result.invoiceNumber || current.invoiceNumber : current.invoiceNumber,
        invoiceDate: !current.invoiceDate || current.invoiceDate === previous?.invoiceDate ? result.invoiceDate || current.invoiceDate : current.invoiceDate,
        total: !current.total || current.total === previousTotal ? remoteTotal || current.total : current.total,
      }));
      setMessage(`Propositions LiteLLM reçues. ${result.lines.length} ligne(s) à vérifier dans le document original.`);
    } catch (cause) { setError(cause instanceof Error ? cause.message : "L’analyse LiteLLM a échoué."); }
    finally { setOcrBusy(false); setOcrProgress(""); }
  }

  async function saveInvoiceLine(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!selectedProject) return;
    const form = event.currentTarget;
    const data = new FormData(form);
    const amountBasis = String(data.get("amountBasis"));
    const status = String(data.get("reviewStatus"));
    setSaving(true); setError(""); setMessage("");
    try {
      await jsonRequest(`/api/projects/${encodeURIComponent(selectedProject.id)}/invoices/${encodeURIComponent(String(data.get("invoiceId")))}/lines/${encodeURIComponent(String(data.get("lineId")))}`, "PATCH", {
        description: String(data.get("description")),
        quantity: String(data.get("quantity")) || null,
        unit: String(data.get("unit")) || null,
        unitPriceCents: optionalEuroInput(String(data.get("unitPrice"))),
        amountBasis,
        taxRateBasisPoints: String(data.get("taxRate")) === "" ? null : Math.round(Number(data.get("taxRate")) * 100),
        taxAmountCents: optionalEuroInput(String(data.get("taxAmount"))),
        lineTotalCents: optionalEuroInput(String(data.get("lineTotal"))),
        reviewStatus: status,
      });
      setDetail(await jsonRequest(projectDetailUrl(selectedProject.id, invoiceSearch, invoiceMin, invoiceMax)));
      setMessage("Ligne mise à jour; le statut de revue est enregistré.");
    } catch (cause) { setError(cause instanceof Error ? cause.message : "La correction de la ligne a échoué."); }
    finally { setSaving(false); }
  }

  async function confirmInvoiceReview(invoice: Invoice) {
    if (!selectedProject || !selectedProject.can_edit) return;
    setSaving(true); setError(""); setMessage("");
    try {
      await jsonRequest(`/api/projects/${encodeURIComponent(selectedProject.id)}/invoices/${encodeURIComponent(invoice.id)}`, "PATCH", {
        action: "confirm_review",
        visibleFields: {
          supplierName: invoice.supplierName,
          invoiceNumber: invoice.invoiceNumber,
          invoiceDate: invoice.invoiceDate,
          totalCents: invoice.totalCents,
        },
      });
      setDetail(await jsonRequest(projectDetailUrl(selectedProject.id, invoiceSearch, invoiceMin, invoiceMax)));
      setMessage("Informations de facture confirmées. Les paiements et le solde du pot n’ont pas été modifiés.");
    } catch (cause) { setError(cause instanceof Error ? cause.message : "La confirmation des informations de facture a échoué."); }
    finally { setSaving(false); }
  }

  async function deleteProjectInvoice(invoice: Invoice) {
    if (!window.confirm(`Supprimer la facture de ${invoice.supplierName} ? La suppression sera refusée si un paiement, mouvement ou écriture comptable y est lié.`)) return;
    setSaving(true); setError(""); setMessage("");
    try {
      await jsonRequest(`/api/accounting/invoices/${encodeURIComponent(invoice.id)}`, "DELETE");
      if (selectedProject) setDetail(await jsonRequest(projectDetailUrl(selectedProject.id, invoiceSearch, invoiceMin, invoiceMax)));
      setMessage("Facture supprimée. Le document original reste conservé dans les documents privés.");
    } catch (cause) { setError(cause instanceof Error ? cause.message : "Suppression impossible."); }
    finally { setSaving(false); }
  }

  async function addMovement(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!selectedProject) return;
    setMovementError("");
    setMovementMessage("");
    const form = event.currentTarget;
    const data = new FormData(form);
    const type = String(data.get("type"));
    let amountCents: number;
    try { amountCents = parseEuroToCents(String(data.get("amount"))); if (amountCents <= 0) throw new RangeError(); }
    catch { setMovementError("Saisissez un montant positif, avec deux décimales au maximum."); return; }
    const file = data.get("proof");
    const paidInCash = data.get("paidInCash") === "on";
    if (paidInCash && file instanceof File && file.size && type !== "supplier_refund") { setMovementError("Ne joignez pas une preuve de virement à un paiement liquide."); return; }
    if (type === "supplier_refund" && (!(file instanceof File) || !file.size)) { setMovementError("Joignez un justificatif du remboursement réellement reçu."); return; }
    const movementRequest = {
      type,
      occurredOn: String(data.get("occurredOn")),
      amountCents,
      invoiceId: String(data.get("invoiceId") ?? "") || null,
      ...(type === "supplier_refund" ? { receivedBy: String(data.get("receivedBy")) } : { paidBy: String(data.get("paidBy")) }),
      paidInCash,
      note: String(data.get("note")),
    };
    const proofFingerprint = file instanceof File && file.size
      ? { name: file.name, size: file.size, lastModified: file.lastModified, type: file.type }
      : null;
    const fingerprint = JSON.stringify({ projectId: selectedProject.id, ...movementRequest, proof: proofFingerprint });
    const storageKey = `compta:project-movement:${selectedProject.id}`;
    if (!projectMovementAttempt.current) {
      try {
        const saved = sessionStorage.getItem(storageKey);
        if (saved) projectMovementAttempt.current = JSON.parse(saved) as { fingerprint: string; key: string; evidenceDocumentId: string | null };
      } catch { /* Storage can be disabled; the in-memory key still protects immediate retries. */ }
    }
    if (!projectMovementAttempt.current || projectMovementAttempt.current.fingerprint !== fingerprint) {
      projectMovementAttempt.current = { fingerprint, key: crypto.randomUUID(), evidenceDocumentId: null };
    }
    const attempt = projectMovementAttempt.current;
    try { sessionStorage.setItem(storageKey, JSON.stringify(attempt)); } catch { /* The request still uses its in-memory key. */ }
    setSaving(true);
    try {
      let evidenceDocumentId = attempt.evidenceDocumentId;
      if (file instanceof File && file.size && !evidenceDocumentId) {
        evidenceDocumentId = await uploadToProject(file);
        attempt.evidenceDocumentId = evidenceDocumentId;
        try { sessionStorage.setItem(storageKey, JSON.stringify(attempt)); } catch { /* The uploaded document remains attached to this attempt in memory. */ }
      }
      await jsonRequest(`/api/projects/${encodeURIComponent(selectedProject.id)}/debours`, "POST", {
        ...movementRequest,
        evidenceDocumentId,
        idempotencyKey: attempt.key,
      });
      setDetail(await jsonRequest(projectDetailUrl(selectedProject.id, invoiceSearch, invoiceMin, invoiceMax)));
      projectMovementAttempt.current = null;
      try { sessionStorage.removeItem(storageKey); } catch { /* Ignore unavailable browser storage. */ }
      form.reset();
      setMovementType("advance");
      setMovementInvoiceId("");
      setMovementMessage("Mouvement de débours enregistré; la situation du pot a été actualisée.");
    } catch (cause) { setMovementError(cause instanceof Error ? cause.message : "Enregistrement impossible."); }
    finally { setSaving(false); }
  }

  async function reconcileHistoricalRefund(movementId: string, invoiceId?: string) {
    if (!selectedProject) return;
    setSaving(true); setError(""); setMessage("");
    try {
      const invoiceQuery = invoiceId ? `?invoiceId=${encodeURIComponent(invoiceId)}` : "";
      await jsonRequest(`/api/projects/${encodeURIComponent(selectedProject.id)}/debours/refunds/${encodeURIComponent(movementId)}/reconcile${invoiceQuery}`, "POST", {});
      setDetail(await jsonRequest(projectDetailUrl(selectedProject.id, invoiceSearch, invoiceMin, invoiceMax)));
      setMessage("Remboursement relié au registre annuel, avec le statut « à vérifier ».");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Le rapprochement du remboursement a échoué.");
    } finally { setSaving(false); }
  }

  async function inviteToProject(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!selectedProject) return;
    setSaving(true); setError(""); setMessage(""); setCreatedInvitationUrl("");
    try {
      const result = await jsonRequest(`/api/projects/${encodeURIComponent(selectedProject.id)}/invitations`, "POST", { email: inviteEmail }) as {
        id: string; email: string; expiresAt: string; invitationUrl: string;
      };
      setProjectInvitations((current) => [{ id: result.id, email: result.email, expiresAt: result.expiresAt, acceptedAt: null, createdAt: new Date().toISOString(), userId: null }, ...current]);
      setCreatedInvitationUrl(result.invitationUrl);
      setCreatedInvitationEmail(result.email);
      setInviteEmail("");
      setMessage("Invitation créée. Transmettez le lien uniquement à l’adresse invitée.");
    } catch (cause) { setError(cause instanceof Error ? cause.message : "Création de l’invitation impossible."); }
    finally { setSaving(false); }
  }

  async function revokeProjectInvitation(invitationId: string) {
    if (!selectedProject) return;
    setSaving(true); setError(""); setMessage("");
    try {
      await jsonRequest(`/api/projects/${encodeURIComponent(selectedProject.id)}/invitations/${encodeURIComponent(invitationId)}`, "DELETE");
      setProjectInvitations((current) => current.filter((invitation) => invitation.id !== invitationId));
      setMessage("Invitation en attente révoquée.");
    } catch (cause) { setError(cause instanceof Error ? cause.message : "Révocation impossible."); }
    finally { setSaving(false); }
  }

  async function revokeProjectMember(userId: string) {
    if (!selectedProject) return;
    setSaving(true); setError(""); setMessage("");
    try {
      await jsonRequest(`/api/projects/${encodeURIComponent(selectedProject.id)}/members/${encodeURIComponent(userId)}`, "DELETE");
      setProjectInvitations((current) => current.map((invitation) => invitation.userId === userId ? { ...invitation, userId: null } : invitation));
      setMessage("Accès retiré de ce chantier.");
    } catch (cause) { setError(cause instanceof Error ? cause.message : "Retrait de l'accès impossible."); }
    finally { setSaving(false); }
  }

  async function copyInvitationLink() {
    if (!createdInvitationUrl) return;
    try {
      await navigator.clipboard.writeText(createdInvitationUrl);
      setMessage("Lien copié.");
    } catch {
      setError("Copie impossible. Sélectionnez le lien et copiez-le manuellement.");
    }
  }

  async function createMandate(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!selectedProject) return;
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
      await jsonRequest(`/api/projects/${encodeURIComponent(selectedProject.id)}/mandates`, "POST", { title: String(data.get("title")), mandateData });
      setMandates(await jsonRequest(`/api/projects/${encodeURIComponent(selectedProject.id)}/mandates${includeArchivedMandates ? "?includeArchived=1" : ""}`));
      form.reset();
      setMandateFeedback({ key: "create", kind: "success", text: "Brouillon créé et visible dans la liste des mandats." });
    } catch (cause) { setMandateFeedback({ key: "create", kind: "error", text: cause instanceof Error ? cause.message : "Création du mandat impossible." }); }
    finally { setMandateBusyKeys((current) => { const next = new Set(current); next.delete("create"); return next; }); }
  }

  async function importMandate(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!selectedProject) return;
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
      await jsonRequest(`/api/projects/${encodeURIComponent(selectedProject.id)}/mandates/import`, "POST", form);
      setMandates(await jsonRequest(`/api/projects/${encodeURIComponent(selectedProject.id)}/mandates${includeArchivedMandates ? "?includeArchived=1" : ""}`));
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
    if (!selectedProject) return;
    setMandateBusyKeys((current) => new Set(current).add(mandate.id));
    setMandateFeedback(null);
    try {
      await jsonRequest(`/api/projects/${encodeURIComponent(selectedProject.id)}/mandates/${encodeURIComponent(mandate.id)}`, "PATCH", { action, amountLimitCents, title, mandateData });
      setMandates(await jsonRequest(`/api/projects/${encodeURIComponent(selectedProject.id)}/mandates${includeArchivedMandates ? "?includeArchived=1" : ""}`));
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

  async function saveMovementEvidence(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!selectedProject || !selectedProject.can_edit) return;
    const data = new FormData(event.currentTarget);
    const file = data.get("evidenceFile");
    if (!(file instanceof File) || !file.size) { setError("Choisissez le justificatif à joindre."); return; }
    setSaving(true); setError(""); setMessage("");
    try {
      const evidenceDocumentId = await uploadToProject(file);
      await jsonRequest(`/api/projects/${encodeURIComponent(selectedProject.id)}/debours`, "PATCH", {
        movementId: String(data.get("movementId")),
        evidenceDocumentId,
      });
      setDetail(await jsonRequest(projectDetailUrl(selectedProject.id, invoiceSearch, invoiceMin, invoiceMax)));
      setMessage("Justificatif associé au mouvement. L’ancien fichier reste conservé dans les documents du chantier.");
    } catch (cause) { setError(cause instanceof Error ? cause.message : "Association du justificatif impossible."); }
    finally { setSaving(false); }
  }

  async function removeMovementEvidence(movementId: string) {
    if (!selectedProject || !selectedProject.can_edit) return;
    setSaving(true); setError(""); setMessage("");
    try {
      await jsonRequest(`/api/projects/${encodeURIComponent(selectedProject.id)}/debours`, "PATCH", {
        movementId,
        evidenceDocumentId: null,
      });
      setDetail(await jsonRequest(projectDetailUrl(selectedProject.id, invoiceSearch, invoiceMin, invoiceMax)));
      setMessage("Justificatif retiré du mouvement. Le fichier reste conservé dans les documents du chantier.");
    } catch (cause) { setError(cause instanceof Error ? cause.message : "Retrait du justificatif impossible."); }
    finally { setSaving(false); }
  }

  async function signMandate(event: FormEvent<HTMLFormElement>, mandate: Mandate) {
    event.preventDefault();
    if (!selectedProject || !mandate.yourPartyRole) return;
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
      await jsonRequest(`/api/projects/${encodeURIComponent(selectedProject.id)}/mandates/${encodeURIComponent(mandate.id)}/sign`, "POST", payload);
      setMandates(await jsonRequest(`/api/projects/${encodeURIComponent(selectedProject.id)}/mandates${includeArchivedMandates ? "?includeArchived=1" : ""}`));
      setMandateFeedback({ key: mandate.id, kind: "success", text: "Signature enregistrée avec le compte authentifié et l’empreinte du mandat." });
    } catch (cause) { setMandateFeedback({ key: mandate.id, kind: "error", text: cause instanceof Error ? cause.message : "Signature impossible." }); }
    finally { setMandateBusyKeys((current) => { const next = new Set(current); next.delete(mandate.id); return next; }); }
  }

  if (loading && !session) return <p role="status">Chargement des chantiers.</p>;
  return (
    <>
      {error && <p role="alert" className="ledger-error">{error}</p>}
      {message && <p role="status">{message}</p>}
      {session?.workspaces.length ? <div className="ledger-bar">
        <label>Espace de travail<select value={workspaceId} disabled={saving} onChange={(event) => { setLoading(true); setWorkspaceId(event.target.value); setDetail(null); }}>
          {session.workspaces.map((workspace) => <option key={workspace.workspace_id} value={workspace.workspace_id}>{workspace.workspace_name}</option>)}
        </select></label>
        {projects.length > 0 && <label>Chantier<select value={projectId} disabled={saving} onChange={(event) => { setDetail(null); setProjectId(event.target.value); }}>
          {projects.map((project) => <option key={project.id} value={project.id}>{project.name}</option>)}
        </select></label>}
      </div> : session?.projects.length ? <p>Projets auxquels ce compte a accès :</p> : <p>Aucun espace ou chantier n&apos;est associé à ce compte.</p>}
      {!session?.workspaces.length && projects.length > 0 && <label>Chantier<select value={projectId} disabled={saving} onChange={(event) => { setDetail(null); setProjectId(event.target.value); }}>
        {projects.map((project) => <option key={project.id} value={project.id}>{project.name}</option>)}
      </select></label>}

      {session?.workspaces.some((workspace) => workspace.workspace_id === workspaceId && workspace.role === "owner") && workspaceBuildings.length > 0 && <section className="ledger-panel" aria-labelledby="create-project-title">
        <h2 id="create-project-title">Créer un chantier</h2>
        <form className="ledger-bar" onSubmit={createProject}>
          <label>Adresse<select name="buildingId" required>{workspaceBuildings.map((building) => <option key={building.building_id} value={building.building_id}>{building.building_label} — {building.address_line1}, {building.postal_code} {building.locality}</option>)}</select></label>
          <label>Nom du chantier<input name="name" required maxLength={200} placeholder="Travaux appartement" /></label>
          <button disabled={saving}>{saving ? "Enregistrement…" : "Créer le chantier"}</button>
        </form>
      </section>}

      {session?.workspaces.some((workspace) => workspace.workspace_id === workspaceId && workspace.role === "owner") && workspaceBuildings.length === 0 && <section className="ledger-panel" aria-labelledby="project-needs-building-title">
        <h2 id="project-needs-building-title">Ajoutez une adresse pour commencer</h2>
        <p>Chaque chantier est rattaché à un bien. Enregistrez d’abord une adresse, puis revenez ici pour créer autant de chantiers que nécessaire.</p>
        <Link className="ledger-link" href="/biens">Gérer mes biens →</Link>
      </section>}

      {selectedProject && detail && <>
        {(() => {
          const paidByInvoice = new Map<string, number>();
          for (const movement of detail.movements) {
            if (movement.movementType === "supplier_payment" && movement.invoiceId) {
              paidByInvoice.set(movement.invoiceId, (paidByInvoice.get(movement.invoiceId) ?? 0) + movement.amountCents);
            }
          }
          return <section className="ledger-panel" aria-labelledby="project-reconciliation-title">
            <h2 id="project-reconciliation-title">Récapitulatif du chantier</h2>
            <p>Les factures représentent les montants dus aux fournisseurs ; les paiements sont affichés séparément. Leurs montants ne sont pas additionnés une seconde fois.</p>
            <div className="ledger-table" tabIndex={0} role="region" aria-labelledby="project-reconciliation-title">
              <table>
                <thead><tr><th>Élément</th><th>Date / validité</th><th>Montant</th><th>Payé / rapproché</th><th>Reste / lien</th><th>Pièce</th></tr></thead>
                <tbody>
                  {mandates.map((mandate) => <tr key={`mandate-${mandate.id}`}>
                    <td>{mandate.imported ? "Mandat importé" : "Mandat"} · {mandate.title} · {mandateStatusLabel(mandate)}</td>
                    <td>{mandate.mandateData ? `${mandate.mandateData.effectiveOn} – ${mandate.mandateData.expiresOn}` : mandate.createdAt ? new Date(mandate.createdAt).toLocaleDateString("fr-FR") : "—"}</td>
                    <td>{mandate.mandateData?.amountLimitCents ? `Plafond ${formatEuroCents(mandate.mandateData.amountLimitCents)}` : mandate.amountLimitCents ? `Plafond ${formatEuroCents(mandate.amountLimitCents)}` : "Montant non renseigné"}</td>
                    <td>{mandate.imported ? "PDF reçu" : `${mandate.signatures.length}/2 signatures`}</td>
                    <td>{mandate.imported ? "À consulter" : "Plafond contractuel, pas une dépense"}</td>
                    <td><a href={`/api/projects/${encodeURIComponent(selectedProject.id)}/mandates/${encodeURIComponent(mandate.id)}/pdf?inline=1`} target="_blank" rel="noreferrer">Ouvrir le mandat</a></td>
                  </tr>)}
                  {detail.allInvoices.map((invoice) => {
                    const paid = paidByInvoice.get(invoice.id) ?? 0;
                    return <tr key={`invoice-${invoice.id}`}>
                      <td>Facture · {invoice.supplierName}{invoice.invoiceNumber ? ` · ${invoice.invoiceNumber}` : ""}</td>
                      <td>{invoice.invoiceDate ?? "Date non renseignée"}</td>
                      <td>{formatEuroCents(invoice.totalCents)}</td>
                      <td>{formatEuroCents(paid)}</td>
                      <td>{formatEuroCents(Math.max(0, invoice.totalCents - paid))} à payer avant remboursements</td>
                      <td><a href={`/api/documents/${encodeURIComponent(invoice.documentId)}`} target="_blank" rel="noreferrer">Facture</a></td>
                    </tr>;
                  })}
                  {detail.movements.map((movement) => <tr key={`movement-${movement.id}`}>
                    <td>{movementLabel(movement.movementType)}{movement.invoiceId ? ` · ${movement.supplierName ?? "Facture liée"}` : " · Non rapproché"}</td>
                    <td>{movement.occurredOn}</td>
                    <td>{formatEuroCents(movement.amountCents)}</td>
                    <td>{movement.movementType === "supplier_payment" && movement.invoiceId ? "Compté dans le payé de la facture" : movement.movementType === "supplier_refund" && movement.financialEntryId ? "Rapproché au registre" : "—"}</td>
                    <td>{movement.invoiceId ? `Facture ${movement.invoiceNumber ?? "associée"}` : "À rapprocher si applicable"}</td>
                    <td>{movement.evidenceDocumentId ? <a href={`/api/documents/${encodeURIComponent(movement.evidenceDocumentId)}`} target="_blank" rel="noreferrer">Justificatif</a> : movement.invoiceDocumentId ? <a href={`/api/documents/${encodeURIComponent(movement.invoiceDocumentId)}`} target="_blank" rel="noreferrer">Facture liée</a> : "—"}</td>
                  </tr>)}
                  {!mandates.length && !detail.allInvoices.length && !detail.movements.length && <tr><td colSpan={6}>Aucun mandat, facture ou mouvement enregistré pour ce chantier.</td></tr>}
                </tbody>
              </table>
            </div>
            <div className="ledger-bar" aria-live="polite">
              <p><strong>Solde dû au mandataire :</strong> {formatEuroCents(detail.summary.ownerOwesMandataryCents)}</p>
              <p><strong>Solde à restituer par le mandataire :</strong> {formatEuroCents(detail.summary.mandataryOwesOwnerCents)}</p>
              <p><strong>Avances sans facture :</strong> {formatEuroCents(detail.summary.advanceAwaitingInvoiceCents)}</p>
              <p><strong>Paiements sans facture :</strong> {formatEuroCents(detail.summary.paymentsAwaitingInvoiceCents)}</p>
            </div>
          </section>;
        })()}
        <section className="ledger-panel" aria-labelledby="debours-balance-title">
          <h2 id="debours-balance-title">Situation du pot de débours — {selectedProject.name}</h2>
          <p><a href={`/api/projects/${encodeURIComponent(selectedProject.id)}/export`}>Télécharger l&apos;export complet du chantier (ZIP)</a></p>
          <div className="ledger-bar" aria-live="polite">
            <p><strong>À restituer au propriétaire :</strong> {formatEuroCents(detail.summary.mandataryOwesOwnerCents)}</p>
            <p><strong>À rembourser au mandataire :</strong> {formatEuroCents(detail.summary.ownerOwesMandataryCents)}</p>
            <p><strong>Avances sans facture :</strong> {formatEuroCents(detail.summary.advanceAwaitingInvoiceCents)}</p>
            <p><strong>Paiements sans facture :</strong> {formatEuroCents(detail.summary.paymentsAwaitingInvoiceCents)}</p>
            <p><strong>Solde de trésorerie du pot :</strong> {formatEuroCents(detail.summary.cashHeldCents)}</p>
          </div>
          {!selectedProject.can_edit && <p role="note">Accès invité en lecture seule.</p>}
        </section>

        {selectedProject.can_edit && <section className="ledger-panel" aria-labelledby="project-invitations-title">
          <h2 id="project-invitations-title">Accès invités à ce chantier</h2>
          <form className="ledger-bar" onSubmit={inviteToProject}>
            <label>Adresse e-mail<input type="email" value={inviteEmail} onChange={(event) => setInviteEmail(event.target.value)} required maxLength={320} /></label>
            <button disabled={saving || !inviteEmail.trim()}>{saving ? "Création…" : "Créer une invitation"}</button>
          </form>
          <p role="note">L’adresse doit aussi être autorisée dans la politique Cloudflare Access du site. L’invité ne verra que ce chantier et y disposera d’un accès en lecture seule.</p>
          {createdInvitationUrl && <div className="ledger-bar">
            <label>Lien à transmettre<input readOnly value={createdInvitationUrl} onFocus={(event) => event.currentTarget.select()} /></label>
            <button type="button" onClick={() => void copyInvitationLink()}>Copier le lien</button>
            <a href={`mailto:${encodeURIComponent(createdInvitationEmail)}?subject=${encodeURIComponent(`Invitation au chantier ${selectedProject.name}`)}&body=${encodeURIComponent(`Acceptez l'invitation avec ce lien : ${createdInvitationUrl}`)}`}>Préparer un e-mail</a>
          </div>}
          {projectInvitations.length ? <ul>{projectInvitations.map((invitation) => <li key={invitation.id}>
            {invitation.email} — {invitation.acceptedAt ? invitation.userId ? "Acceptée" : "Accès retiré" : new Date(invitation.expiresAt) <= new Date() ? "Expirée" : "En attente"}
            {!invitation.acceptedAt && <button type="button" disabled={saving} onClick={() => void revokeProjectInvitation(invitation.id)}>Révoquer</button>}
            {invitation.acceptedAt && invitation.userId && <button type="button" disabled={saving} onClick={() => void revokeProjectMember(invitation.userId!)}>Retirer l&apos;accès</button>}
          </li>)}</ul> : <p>Aucune invitation créée pour ce chantier.</p>}
        </section>}

        <section className="ledger-panel" aria-labelledby="project-mandates-title">
          <h2 id="project-mandates-title">Mandats de débours</h2>
          {selectedProject.can_edit && <button type="button" className="mandate-trash-toggle" aria-pressed={includeArchivedMandates} onClick={() => setIncludeArchivedMandates((visible) => !visible)}>{includeArchivedMandates ? "Masquer la corbeille" : "Afficher la corbeille"}</button>}
          {mandateFeedback && mandateFeedback.key !== "create" && mandateFeedback.key !== "import" && !mandates.some((item) => item.id === mandateFeedback.key) && <p role={mandateFeedback.kind === "error" ? "alert" : "status"} className={mandateFeedback.kind === "error" ? "ledger-error" : "mandate-feedback"}>{mandateFeedback.text}</p>}
          {selectedProject.can_edit && <details>
            <summary>Créer un brouillon de mandat</summary>
            {!profileLoaded ? <p role="status">Chargement des informations de profil…</p> : <form key={`${selectedProject.id}-${profile?.displayName ?? ""}`} className="ledger-bar" onSubmit={createMandate}>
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
            </form>}
            {mandateFeedback?.key === "create" && <p role={mandateFeedback.kind === "error" ? "alert" : "status"} className={mandateFeedback.kind === "error" ? "ledger-error" : "mandate-feedback"}>{mandateFeedback.text}</p>}
            <p role="note">Le brouillon est verrouillé dès la première signature. Vérifiez les noms, e-mails, achats autorisés, plafond et conditions avant de le créer.</p>
          </details>}
          {selectedProject.can_edit && <details>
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
            {mandate.amountLimitReviewStatus === "needs_review" && selectedProject.can_edit && !mandate.archivedAt && <form className="ledger-bar" onSubmit={(event) => { event.preventDefault(); try { const amount = parseMandateAmountEdit(String(new FormData(event.currentTarget).get("reviewedAmount") ?? "")); if (!amount) throw new Error(); void updateMandate(mandate, "review_amount", amount); } catch { setMandateFeedback({ key: mandate.id, kind: "error", text: "Saisissez un plafond positif avant validation." }); } }}>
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

        {selectedProject.can_edit && <section className="ledger-panel" aria-labelledby="add-invoice-title">
          <h2 id="add-invoice-title">Ajouter une facture au chantier</h2>
          <form className="ledger-bar" onSubmit={createInvoice}>
            <label>Fournisseur<input name="supplier" value={invoiceFields.supplier} onChange={(event) => setInvoiceFields((current) => ({ ...current, supplier: event.target.value }))} required maxLength={300} /></label>
            <label>Numéro de facture<input name="invoiceNumber" value={invoiceFields.invoiceNumber} onChange={(event) => setInvoiceFields((current) => ({ ...current, invoiceNumber: event.target.value }))} maxLength={120} /></label>
            <label>Date de facture<input name="invoiceDate" type="date" value={invoiceFields.invoiceDate} onChange={(event) => setInvoiceFields((current) => ({ ...current, invoiceDate: event.target.value }))} /></label>
            <label>Total de la facture<input name="total" inputMode="decimal" value={invoiceFields.total} onChange={(event) => setInvoiceFields((current) => ({ ...current, total: event.target.value }))} required /></label>
            <label>Fichier facture<input name="invoiceFile" type="file" accept="application/pdf,image/jpeg,image/png,image/webp" onChange={(event) => { void readInvoiceFile(event.currentTarget.files?.[0] ?? null); }} required /></label>
            <button disabled={saving || ocrBusy}>{saving ? "Enregistrement…" : ocrBusy ? "Lecture OCR en cours…" : "Enregistrer la facture"}</button>
          </form>
          {ocrProgress && <p role="status">{ocrProgress}</p>}
          {invoiceOcr && selectedInvoiceFile && invoiceOcrNeedsSecondPass(invoiceOcr) && <p>La lecture locale semble incomplète. Vous pouvez envoyer les pages converties en images au LiteLLM configuré par l’administrateur. Aucun envoi n’a lieu sans votre action.</p>}
          {invoiceOcr && selectedInvoiceFile && invoiceOcrNeedsSecondPass(invoiceOcr) && <button type="button" className="secondary-button" disabled={saving || ocrBusy} onClick={() => void retryInvoiceWithLiteLLM()}>{ocrBusy ? "Analyse en cours…" : "Envoyer les pages à LiteLLM pour une seconde lecture"}</button>}
          <p>OCR dans le navigateur. Contrôlez et corrigez les champs avant la sauvegarde; les valeurs reconnues restent à confirmer.</p>
        </section>}

        {selectedProject.can_edit && <section className="ledger-panel" aria-labelledby="add-movement-title">
          <h2 id="add-movement-title">Ajouter un mouvement</h2>
          {movementError && <p role="alert" className="ledger-error">{movementError}</p>}
          {movementMessage && <p role="status">{movementMessage}</p>}
          <form className="ledger-bar" onSubmit={addMovement}>
            <label>Type<select name="type" value={movementType} onChange={(event) => { setMovementType(event.target.value); if (event.target.value !== "supplier_payment" && event.target.value !== "supplier_refund") setMovementInvoiceId(""); }}>
              <option value="advance">Avance vers le mandataire</option><option value="reimbursement">Remboursement au mandataire</option>
              <option value="supplier_payment">Paiement fournisseur</option><option value="supplier_refund">Remboursement fournisseur</option>
              <option value="return">Restitution au propriétaire</option>
            </select></label>
            <label>Date<input name="occurredOn" type="date" defaultValue={localToday()} required /></label>
            <label>Montant<input name="amount" inputMode="decimal" required /></label>
            <label>Facture liée<select name="invoiceId" value={movementInvoiceId} onChange={(event) => setMovementInvoiceId(event.target.value)} disabled={movementType !== "supplier_payment" && movementType !== "supplier_refund"} required={movementType === "supplier_payment" || movementType === "supplier_refund"}>
              <option value="">{movementType === "supplier_payment" ? "Choisir la facture payée" : movementType === "supplier_refund" ? "Choisir la facture remboursée" : "Aucune facture liée"}</option>
              {detail.allInvoices.map((invoice) => <option key={invoice.id} value={invoice.id}>{invoice.supplierName} — {formatEuroCents(invoice.totalCents)}</option>)}
            </select></label>
            {movementType === "supplier_payment" && <p>Le paiement sera ajouté au registre annuel à la date indiquée. Choisissez d&apos;abord la facture correspondante.</p>}
            {movementType === "supplier_refund" && <p>N&apos;enregistrez ce mouvement que lorsque l&apos;argent a réellement été reçu. Un avoir imputé sur une facture future n&apos;est pas un encaissement et reste à rapprocher séparément. Le remboursement reçu est plafonné aux paiements enregistrés et ajouté au registre à vérifier, sans qualification fiscale automatique.</p>}
            {movementType === "supplier_refund" ? <label>Remboursement reçu par<select name="receivedBy" defaultValue="mandatary"><option value="mandatary">Mandataire</option><option value="owner">Propriétaire</option><option value="other">Autre</option></select></label> : <label>Payé par<select name="paidBy" defaultValue="mandatary"><option value="mandatary">Mandataire</option><option value="owner">Propriétaire</option><option value="other">Autre</option></select></label>}
            <label>{movementType === "supplier_refund" ? "Justificatif du remboursement reçu" : "Preuve de virement ou justificatif"}<input name="proof" type="file" accept="application/pdf,image/jpeg,image/png,image/webp" required={movementType === "supplier_refund"} /></label>
            <label className="checkbox-label"><input name="paidInCash" type="checkbox" /> {movementType === "supplier_refund" ? "Remboursement reçu en espèces" : "Paiement en liquide"}</label>
            <label>Note<input name="note" maxLength={1000} /></label>
            <button disabled={saving}>{saving ? "Enregistrement…" : "Ajouter le mouvement"}</button>
          </form>
        </section>}

        <section className="ledger-panel" aria-labelledby="project-invoices-title">
          <h2 id="project-invoices-title">Factures ({visibleInvoices.length}{visibleInvoices.length !== detail.invoiceCount ? ` / ${detail.invoiceCount}` : ""})</h2>
          <div className="ledger-bar" role="search" aria-label="Rechercher une facture ou une ligne">
            <label>Fournisseur, référence ou produit<input value={invoiceSearch} onChange={(event) => setInvoiceSearch(event.target.value)} placeholder="Ex. peinture, fournisseur, référence" /></label>
            <label>Montant min. (€)<input inputMode="decimal" value={invoiceMin} onChange={(event) => setInvoiceMin(event.target.value)} /></label>
            <label>Montant max. (€)<input inputMode="decimal" value={invoiceMax} onChange={(event) => setInvoiceMax(event.target.value)} /></label>
          </div>
          {visibleInvoices.length ? <div className="ledger-table" tabIndex={0} role="region" aria-labelledby="project-invoices-title"><table><thead><tr><th>Fournisseur</th><th>Référence</th><th>Date</th><th>Total</th><th>Document</th><th>Lignes reconnues</th></tr></thead><tbody>{visibleInvoices.map((invoice) => <tr key={invoice.id}>
            <td>{invoice.supplierName}</td><td>{invoice.invoiceNumber || "-"}</td><td>{invoice.invoiceDate || "-"}</td><td>{formatEuroCents(invoice.totalCents)}</td>
            <td><a href={`/api/documents/${encodeURIComponent(invoice.documentId)}`} target="_blank" rel="noreferrer">Prévisualiser</a><br /><span>{invoice.extractionStatus === "confirmed" ? "Informations vérifiées" : "Informations à vérifier"}</span>{selectedProject.can_edit && <>{invoice.extractionStatus !== "confirmed" && <><br /><button type="button" className="secondary-button" disabled={saving} onClick={() => void confirmInvoiceReview(invoice)}>Confirmer les informations affichées</button></>}<br /><button type="button" className="secondary-button" disabled={saving} onClick={() => void deleteProjectInvoice(invoice)}>Supprimer la facture</button></>}</td>
            <td><details><summary>{invoice.lineItems.length} ligne(s)</summary>
              {invoice.lineItems.length ? <div className="ledger-table" tabIndex={0} role="region" aria-label="Lignes reconnues de la facture"><table><thead><tr><th>Ligne</th><th>Désignation</th><th>Quantité</th><th>Prix unitaire</th><th>Total ligne</th><th>Base</th><th>Origine / confiance</th><th>Revue</th><th>Action</th></tr></thead><tbody>{invoice.lineItems.map((line) => <tr key={line.id}>
                <td>{line.lineNumber}{line.sourcePage ? ` · p. ${line.sourcePage}` : ""}</td><td>{line.description}</td>
                <td>{line.quantity ? `${line.quantity}${line.unit ? ` ${line.unit}` : ""}` : "-"}</td>
                <td>{line.unitPriceCents === null ? "-" : formatEuroCents(line.unitPriceCents)}</td>
                <td>{line.lineTotalCents === null ? "-" : formatEuroCents(line.lineTotalCents)}</td>
                <td>{line.amountBasis === "before_tax" ? "HT" : line.amountBasis === "after_tax" ? "TTC" : "à préciser"}</td>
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
            </details></td>
          </tr>)}</tbody></table></div> : <p>{detail.invoiceCount ? "Aucune facture ne correspond à ces filtres." : "Aucune facture enregistrée pour ce chantier."}</p>}
          <p role="note">La confirmation porte sur le fournisseur, la référence, la date et le total affichés. Elle ne confirme pas les lignes reconnues. Les paiements enregistrés affectent le pot de débours ; confirmer les informations d’une facture ne crée ni ne modifie un paiement et ne change pas la trésorerie.</p>
        </section>
        {!!detail.attachments?.length && <section className="ledger-panel" aria-labelledby="accounting-attachments">
            <h2 id="accounting-attachments">Justificatifs de la comptabilité</h2>
            <ul>{detail.attachments.map((file) => <li key={file.id}>
              <a href={`/api/documents/${encodeURIComponent(file.id)}`} target="_blank" rel="noreferrer">{file.filename}</a>
            </li>)}</ul>
        </section>}
        <section className="ledger-panel" aria-labelledby="movements-title">
          <h2 id="movements-title">Mouvements ({detail.movements.length})</h2>
          {detail.movements.length ? <div className="ledger-table" tabIndex={0} role="region" aria-labelledby="movements-title"><table><thead><tr><th>Date</th><th>Mouvement</th><th>Montant</th><th>Facture / justificatif</th><th>Note</th></tr></thead><tbody>{detail.movements.map((movement) => <tr key={movement.id}>
            <td>{movement.occurredOn}</td><td>{movementLabel(movement.movementType)}{movement.paidInCash ? " · liquide" : ""}{movement.movementType === "supplier_payment" ? ` · payé par ${movement.paidBy === "owner" ? "le propriétaire" : movement.paidBy === "mandatary" ? "le mandataire" : "un tiers"}` : ""}{movement.receivedBy ? ` · reçu par ${movement.receivedBy === "owner" ? "le propriétaire" : movement.receivedBy === "mandatary" ? "le mandataire" : "un tiers"}` : ""}{movement.movementType === "supplier_refund" && (movement.financialEntryId ? <span> · Inscrit au registre</span> : movement.invoiceId && selectedProject.can_edit ? <><span> · </span><button type="button" className="secondary-button" disabled={saving} onClick={() => void reconcileHistoricalRefund(movement.id)}>Rapprocher au registre</button></> : movement.invoiceId ? <span> · À rapprocher par le propriétaire</span> : <span> · Facture à associer</span>)}</td><td>{formatEuroCents(movement.amountCents)}</td>
            <td>{movement.invoiceId ? `${movement.supplierName ?? "Facture"}${movement.invoiceNumber ? ` · ${movement.invoiceNumber}` : ""}` : "Sans facture liée"}{movement.movementType === "supplier_refund" && !movement.invoiceId && selectedProject.can_edit && <form className="ledger-bar" onSubmit={(event) => { event.preventDefault(); const invoiceId = String(new FormData(event.currentTarget).get("invoiceId") ?? ""); if (invoiceId) void reconcileHistoricalRefund(movement.id, invoiceId); }}><label>Associer à la facture<select name="invoiceId" defaultValue="" required><option value="">Choisir une facture du chantier</option>{detail.invoices.map((invoice) => <option key={invoice.id} value={invoice.id}>{invoice.supplierName}{invoice.invoiceNumber ? ` · ${invoice.invoiceNumber}` : ""} · {formatEuroCents(invoice.totalCents)}</option>)}</select></label><button disabled={saving || detail.invoices.length === 0}>{saving ? "Rapprochement…" : "Associer et rapprocher"}</button></form>}{movement.evidenceDocumentId && <> · <a href={`/api/documents/${encodeURIComponent(movement.evidenceDocumentId)}`} target="_blank" rel="noreferrer">Justificatif</a></>}{movement.invoiceDocumentId && <> · <a href={`/api/documents/${encodeURIComponent(movement.invoiceDocumentId)}`} target="_blank" rel="noreferrer">Facture</a></>}{selectedProject.can_edit && !movement.paidInCash && <div className="ledger-bar"><form onSubmit={(event) => void saveMovementEvidence(event)}><input type="hidden" name="movementId" value={movement.id} /><label>{movement.evidenceDocumentId ? "Remplacer le justificatif" : "Ajouter un justificatif"}<input name="evidenceFile" type="file" accept="application/pdf,image/jpeg,image/png,image/webp" required /></label><button disabled={saving}>{saving ? "Enregistrement…" : "Joindre"}</button></form>{movement.evidenceDocumentId && <button type="button" disabled={saving} onClick={() => void removeMovementEvidence(movement.id)}>Retirer</button>}</div>}</td>
            <td>{movement.note || "—"}</td>
          </tr>)}</tbody></table></div> : <p>Aucun mouvement enregistré pour ce chantier.</p>}
        </section>
      </>}
      {projects.length === 0 && !loading && <p>Aucun chantier. Un propriétaire peut en créer un ci-dessus.</p>}
    </>
  );
}
