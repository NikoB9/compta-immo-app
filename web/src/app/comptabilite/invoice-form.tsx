"use client";

import { useState } from "react";
import type { FormEvent } from "react";
import { parseEuroToCents } from "../../../../packages/domain/src/money.js";
import type { DuplicateNotice } from "@/server/ledger/duplicates";
import DuplicateWarning, { duplicateFrom, isDuplicateConfirmed } from "../duplicate-warning";
import { InvoiceReaderStatus, ocrPayload, type useInvoiceReader } from "../invoice-reader";
import { requestJson } from "../request-json";
import { attemptKey, forgetAttempt } from "./attempt-key";
import { BuildingSelect, defaultBuildingId } from "./building-select";
import type { Ledger } from "./ledger-types";

export default function InvoiceForm({ ledger, reader, onClose }: { ledger: Ledger; reader: ReturnType<typeof useInvoiceReader>; onClose: () => void }) {
  const { workspaceId, year, busy, run } = ledger;
  const buildings = ledger.buildings.filter((building) => building.active);
  const [buildingId, setBuildingId] = useState(defaultBuildingId(buildings, ledger.buildingId));
  const [duplicate, setDuplicate] = useState<DuplicateNotice | null>(null);
  const units = buildings.find((building) => building.building_id === buildingId)?.units.filter((unit) => unit.active) ?? [];
  const projects = ledger.projects.filter((project) => project.building_id === buildingId && project.status === "active");

  function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    const confirmed = isDuplicateConfirmed(event);
    setDuplicate(null);
    run(async () => {
      const file = data.get("invoiceFile");
      const totalCents = parseEuroToCents(String(data.get("invoiceTotal")));
      if (totalCents <= 0) throw new Error("Saisissez un total de facture positif.");
      if (!(file instanceof File) || !file.size) throw new Error("Choisissez le fichier de la facture.");
      const fields = {
        workspaceId, buildingId,
        unitId: String(data.get("unitId")),
        projectId: String(data.get("projectId")),
        supplierName: String(data.get("supplierName")),
        invoiceNumber: String(data.get("invoiceNumber")),
        invoiceDate: String(data.get("invoiceDate")),
      };
      const storageKey = `compta:invoice-create:${workspaceId}`;
      const payload = new FormData();
      for (const [name, value] of Object.entries(fields)) payload.set(name, value);
      payload.set("totalCents", String(totalCents));
      payload.set("idempotencyKey", attemptKey(storageKey, JSON.stringify([fields, totalCents, file.name, file.size, file.lastModified, file.type])));
      payload.set("file", file, file.name);
      if (confirmed) payload.set("confirmDuplicate", "true");
      try {
        const { id } = await requestJson<{ id: string }>("/api/accounting/invoices", "POST", payload);
        if (reader.ocr) await requestJson(`/api/accounting/invoices/${encodeURIComponent(id)}/ocr`, "POST", { workspaceId, ...ocrPayload(reader.ocr, { ...fields, totalCents }) });
      } catch (cause) {
        const found = duplicateFrom(cause);
        if (!found) throw cause;
        setDuplicate(found);
        return "";
      }
      forgetAttempt(storageKey);
      onClose();
      const invoiceYear = Number(fields.invoiceDate.slice(0, 4));
      return `Facture enregistrée${invoiceYear > year ? ` dans l’année ${invoiceYear}` : ""}. La dépense sera créée quand vous saisirez le paiement.`;
    });
  }

  return <>
    <form className="ledger-bar" aria-label="Nouvelle facture" onSubmit={save} onChange={() => setDuplicate(null)}>
      <label>Facture PDF ou image<input name="invoiceFile" type="file" accept="application/pdf,image/jpeg,image/png,image/webp" required autoFocus
        onChange={(event) => void reader.read(event.currentTarget.files?.[0] ?? null)} /></label>
      <label>Fournisseur<input name="supplierName" value={reader.fields.supplierName} onChange={(event) => reader.setField("supplierName", event.target.value)} required maxLength={300} /></label>
      <label>Numéro de facture<input name="invoiceNumber" value={reader.fields.invoiceNumber} onChange={(event) => reader.setField("invoiceNumber", event.target.value)} maxLength={120} /></label>
      <label>Date de facture<input name="invoiceDate" type="date" value={reader.fields.invoiceDate} onChange={(event) => reader.setField("invoiceDate", event.target.value)} /></label>
      <label>Total TTC (€)<input name="invoiceTotal" inputMode="decimal" value={reader.fields.total} onChange={(event) => reader.setField("total", event.target.value)} required maxLength={32} /></label>
      <BuildingSelect buildings={buildings} value={buildingId} onChange={setBuildingId} />
      <label>Appartement<select key={`unit-${buildingId}`} name="unitId" defaultValue=""><option value="">Toute l’adresse</option>{units.map((unit) => <option key={unit.id} value={unit.id}>{unit.reference}</option>)}</select></label>
      <label>Chantier lié<select key={`project-${buildingId}`} name="projectId" defaultValue=""><option value="">Aucun chantier</option>{projects.map((project) => <option key={project.project_id} value={project.project_id}>{project.project_name}</option>)}</select></label>
      <div className="button-row">
        <button disabled={busy || reader.busy || !buildingId}>{busy ? "Enregistrement…" : reader.busy ? "Lecture OCR en cours…" : "Enregistrer la facture"}</button>
        <button type="button" className="secondary-button" onClick={onClose}>Annuler</button>
      </div>
      {duplicate && <DuplicateWarning workspaceId={workspaceId} duplicate={duplicate} busy={busy} onDismiss={() => setDuplicate(null)} />}
    </form>
    <InvoiceReaderStatus reader={reader} />
  </>;
}
