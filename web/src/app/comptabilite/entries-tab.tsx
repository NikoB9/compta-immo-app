"use client";

import { useEffect, useRef, useState } from "react";
import { serializeReadableLedgerCsv } from "../../../../packages/domain/src/annual-csv.js";
import { formatEuroCents } from "../../../../packages/domain/src/money.js";
import { frenchDate } from "../ledger-format";
import { DOCUMENT_TYPES, requestJson, uploadDocument } from "../request-json";
import { EntryAllocationForm } from "./allocation-fields";
import AnnualTotals from "./annual-totals";
import { buildingAddress } from "./building-select";
import { downloadCsv } from "./download-csv";
import { entryCells, entryTitle } from "./entry-cells";
import EntryForm from "./entry-form";
import type { Entry, Ledger, ReviewStatus } from "./ledger-types";
import ProjectLink from "./project-link";
import { focusRow, RecordRow, RecordTable, RowToggle } from "./record-table";

const COLUMNS = [
  { key: "date", label: "Date" }, { key: "title", label: "Libellé" }, { key: "property", label: "Bien" }, { key: "category", label: "Catégorie" },
  { key: "status", label: "Statut" }, { key: "amount", label: "Montant" }, { key: "actions", label: "Actions" },
] as const;
const MAX_FILE_BYTES = 25 * 1024 * 1024;
type Panel = "more" | "edit" | "split";

export default function EntriesTab({ entries, ledger }: { entries: Entry[]; ledger: Ledger }) {
  const { year, workspaceId, buildingId, propertyName, busy, loading, run, attempt, revision } = ledger;
  const [adding, setAdding] = useState(false);
  const [open, setOpen] = useState<{ id: string; panel: Panel } | null>(null);
  const [archive, setArchive] = useState<Entry[] | "failed" | null>(null);
  const [showArchive, setShowArchive] = useState(false);
  const addButton = useRef<HTMLButtonElement>(null);
  const archived = Array.isArray(archive) ? archive.filter((entry) => !buildingId || entry.buildingRef === buildingId) : [];

  useEffect(() => {
    if (!showArchive) return;
    const controller = new AbortController();
    requestJson<Entry[]>(`/api/accounting/entries?workspaceId=${encodeURIComponent(workspaceId)}&year=${year}&archived=true`, "GET", undefined, controller.signal)
      .then(setArchive).catch(() => { if (!controller.signal.aborted) setArchive("failed"); });
    return () => controller.abort();
  }, [showArchive, workspaceId, year, revision]);

  const toggle = (id: string, panel: Panel) => setOpen(open?.id === id && open.panel === panel ? null : { id, panel });
  const closeForm = () => { setAdding(false); addButton.current?.focus(); };

  function review(entry: Entry, status: ReviewStatus, categoryCode = entry.categoryCode) {
    run(async () => {
      await requestJson(`/api/accounting/entries/${encodeURIComponent(entry.id)}/review`, "PATCH", { workspaceId, status, categoryCode });
      if (status === "confirmed") return "Écriture vérifiée.";
      if (status === "excluded") return "Écriture exclue. Elle ne compte plus dans les totaux ni dans le registre téléchargé.";
      return categoryCode !== entry.categoryCode ? "Catégorie enregistrée. L’écriture est à vérifier." : "Écriture remise à vérifier.";
    });
  }

  function attach(entry: Entry, file: File) {
    run(async () => {
      if (!file.size || file.size > MAX_FILE_BYTES) throw new Error("Le fichier doit contenir des données et faire au plus 25 Mio.");
      const result = await uploadDocument(file, workspaceId, { "x-entry-reference": entry.id });
      return `Document « ${result.originalFilename} » ajouté à l’écriture.`;
    });
  }

  function archiveEntry(entry: Entry) {
    if (!window.confirm(`Archiver l’écriture du ${frenchDate(entry.occurredOn)} « ${entryTitle(entry)} » de ${formatEuroCents(entry.amountCents)} ? Elle pourra être restaurée.`)) return;
    run(async () => {
      await requestJson("/api/accounting/entries", "DELETE", { workspaceId, id: entry.id });
      setOpen(null);
      return "Écriture archivée. Elle peut être restaurée depuis les écritures archivées.";
    });
  }

  function restore(entry: Entry) {
    run(async () => {
      await requestJson(`/api/accounting/entries/${encodeURIComponent(entry.id)}/restore`, "POST", { workspaceId });
      return "Écriture restaurée.";
    });
  }

  const exportReadable = () => downloadCsv(`registre-${year}.csv`, serializeReadableLedgerCsv(year, entries, {
    propertyName: (ref) => {
      const building = ledger.buildings.find((item) => item.building_id === ref);
      return building ? buildingAddress(building) : "Bien inconnu";
    },
    documentUrl: (id) => new URL(`/api/documents/${encodeURIComponent(id)}`, window.location.origin).href,
  }));

  function mainAction(entry: Entry) {
    if (entry.reviewStatus === "confirmed" || entry.reviewStatus === "excluded") return null;
    if (entry.categoryCode || entry.allocations?.length) return <button type="button" disabled={busy} aria-label={`Confirmer : ${entryTitle(entry)}`} onClick={() => review(entry, "confirmed")}>Confirmer</button>;
    return <RowToggle primary id={entry.id} open={open?.id === entry.id} name={`Classer : ${entryTitle(entry)}`} onToggle={() => toggle(entry.id, "more")}>Classer</RowToggle>;
  }

  function detail(entry: Entry) {
    if (open?.id !== entry.id) return null;
    const back = () => { setOpen({ id: entry.id, panel: "more" }); focusRow(entry.id); };
    if (open.panel === "edit") return <EntryForm entry={entry} ledger={ledger} onClose={back} />;
    if (open.panel === "split") return <EntryAllocationForm entry={entry} ledger={ledger} onClose={back} />;
    const split = Boolean(entry.allocations?.length);
    const generated = entry.linkedInvoicePayment || entry.linkedProjectMovement;
    const categories = ledger.categories.filter((category) => category.entryType === entry.entryType);
    return <>
      <div className="ledger-bar">
        {split ? <p>Répartie sur {entry.allocations?.length} rubriques. Modifiez la répartition pour changer les catégories.</p> : <label>Catégorie<select value={entry.categoryCode ?? ""} disabled={busy} onChange={(event) => review(entry, "needs_review", event.target.value || null)}>
          <option value="">Non classée</option>
          {entry.categoryCode && !categories.some((category) => category.code === entry.categoryCode) && <option value={entry.categoryCode}>{entry.categoryCode} (à remplacer)</option>}
          {categories.map((category) => <option key={category.code} value={category.code}>{category.label}</option>)}
        </select></label>}
        <label>Ajouter une facture ou un justificatif<input type="file" accept={DOCUMENT_TYPES} disabled={busy} onChange={(event) => {
          const file = event.currentTarget.files?.[0];
          event.currentTarget.value = "";
          if (file) attach(entry, file);
        }} /></label>
      </div>
      <p>Part administrative : {formatEuroCents(entry.administrativeAmountCents ?? entry.amountCents)}. Frais annexes internes : {formatEuroCents(entry.internalOnlyCents ?? 0)}.
        {entry.linkedInvoicePayment ? " Cette écriture vient d’un paiement de facture. Corrigez-la depuis l’onglet Factures."
          : entry.linkedProjectMovement && " Cette écriture vient d’un remboursement fournisseur. Corrigez-la depuis son chantier."}</p>
      {(entry.documents ?? []).map((file) => <div key={file.id} className="record-file"><span>{file.originalFilename}</span>
        <ProjectLink ledger={ledger} source={{ documentId: file.id, buildingId: entry.buildingRef, invoiceId: file.invoiceId, entryRef: entry.id, projectId: file.projectId }} />
      </div>)}
      <div className="button-row">
        {!generated && <button type="button" className="secondary-button" disabled={busy} onClick={() => toggle(entry.id, "edit")}>Modifier</button>}
        {!(entry.internalOnlyCents ?? 0) && <button type="button" className="secondary-button" disabled={busy} onClick={() => toggle(entry.id, "split")}>{split ? "Modifier la répartition" : "Répartir sur plusieurs rubriques"}</button>}
        {entry.reviewStatus !== "needs_review" && <button type="button" className="secondary-button" disabled={busy} onClick={() => review(entry, "needs_review")}>Remettre à vérifier</button>}
        {entry.reviewStatus !== "excluded" && <button type="button" className="secondary-button" disabled={busy} onClick={() => review(entry, "excluded")}>Exclure des totaux</button>}
        {!generated && <button type="button" className="secondary-button" disabled={busy} onClick={() => archiveEntry(entry)}>Archiver</button>}
      </div>
    </>;
  }

  return <>
    {!loading && <AnnualTotals title={`Totaux ${year} · ${buildingId ? propertyName(buildingId) : "tous les biens"}`} entries={entries} propertyName={buildingId ? undefined : propertyName} />}
    <section className="ledger-panel" aria-labelledby="entries-title">
      <div className="panel-heading">
        <h2 id="entries-title">Écritures de {year}</h2>
        <div className="button-row">
          <button type="button" ref={addButton} aria-expanded={adding} disabled={!ledger.buildings.length} onClick={() => setAdding(!adding)}>Ajouter une écriture</button>
          <button type="button" className="secondary-button" disabled={!entries.length} onClick={() => attempt(exportReadable)}>Télécharger le registre</button>
        </div>
      </div>
      {adding && <EntryForm ledger={ledger} onClose={closeForm} />}
      {entries.length ? <RecordTable label={`Écritures de ${year}`} columns={COLUMNS}>{entries.map((entry) => <RecordRow key={entry.id} id={entry.id} columns={COLUMNS}
        linked={ledger.linkedRow === entry.id} muted={entry.reviewStatus === "excluded"} detail={detail(entry)} cells={{
          ...entryCells(entry, ledger),
          actions: <>{mainAction(entry)}<RowToggle id={entry.id} open={open?.id === entry.id} name={`Plus d’actions : ${entryTitle(entry)}`} onToggle={() => toggle(entry.id, "more")}>Plus</RowToggle></>,
        }} />)}</RecordTable> : <p>{loading ? "Chargement du registre…" : "Aucune écriture pour cette année."}</p>}
      <details onToggle={(event) => setShowArchive(event.currentTarget.open)}>
        <summary>Écritures archivées</summary>
        {archived.length ? <RecordTable label={`Écritures archivées de ${year}`} columns={COLUMNS}>{archived.map((entry) => <RecordRow key={entry.id} id={entry.id} columns={COLUMNS} cells={{
          ...entryCells(entry, ledger),
          actions: <button type="button" disabled={busy} aria-label={`Restaurer l’écriture : ${entryTitle(entry)}`} onClick={() => restore(entry)}>Restaurer</button>,
        }} />)}</RecordTable> : archive === "failed" ? <p role="alert" className="ledger-error">Impossible de charger les écritures archivées. Rechargez la page.</p>
          : <p>{archive ? "Aucune écriture archivée pour cette année." : "Chargement des écritures archivées…"}</p>}
      </details>
    </section>
  </>;
}
