"use client";

import { useRef, useState } from "react";
import { parseAnnualLedgerCsv, serializeAnnualLedgerCsv } from "../../../../packages/domain/src/annual-csv.js";
import { requestJson } from "../request-json";
import { BuildingSelect, defaultBuildingId } from "./building-select";
import { downloadCsv } from "./download-csv";
import { entryCells } from "./entry-cells";
import type { Entry, Ledger } from "./ledger-types";
import { RecordRow, RecordTable } from "./record-table";

const MAX_CSV_BYTES = 2 * 1024 * 1024;
const PREVIEW_ROWS = 20;
const COLUMNS = [
  { key: "date", label: "Date" }, { key: "title", label: "Libellé" }, { key: "property", label: "Bien" }, { key: "category", label: "Catégorie" }, { key: "amount", label: "Montant" },
] as const;

/** The backup of a year, and its return into the register. */
export default function CsvImport({ yearEntries, ledger }: { yearEntries: Entry[]; ledger: Ledger }) {
  const { workspaceId, year, busy, loading, run, attempt } = ledger;
  const buildings = ledger.buildings.filter((building) => building.active);
  const [chosenBuildingId, setChosenBuildingId] = useState("");
  const [file, setFile] = useState<{ csv: string; preview: ReturnType<typeof parseAnnualLedgerCsv> } | null>(null);
  const reading = useRef(0);
  const buildingId = chosenBuildingId || defaultBuildingId(buildings, ledger.buildingId);
  const known = new Set(yearEntries.map((entry) => entry.id));
  const conflicts = file?.preview.rows.filter((entry) => known.has(entry.id)).length ?? 0;

  function read(source: File) {
    const id = ++reading.current;
    setFile(null);
    attempt(async () => {
      if (source.size > MAX_CSV_BYTES) throw new Error("Le fichier doit faire au plus 2 Mio.");
      const csv = await source.arrayBuffer().then((bytes) => new TextDecoder("utf-8", { fatal: true }).decode(bytes))
        .catch(() => { throw new Error("Impossible de lire ce fichier. Vérifiez qu’il est encodé en UTF-8."); });
      if (id === reading.current) setFile({ csv, preview: parseAnnualLedgerCsv(csv, { expectedTaxYear: year }) });
    });
  }

  function confirm() {
    if (!file) return;
    run(async () => {
      const { imported } = await requestJson<{ imported: number }>("/api/accounting/import", "POST", { workspaceId, defaultBuildingId: buildingId, year, csv: file.csv });
      setFile(null);
      return `${imported} écriture(s) importée(s), à vérifier.`;
    });
  }

  return <section className="ledger-panel" aria-labelledby="import-title">
    <h2 id="import-title">Sauvegarde et import CSV</h2>
    <p>La sauvegarde contient toutes les écritures de {year}, tous biens confondus, y compris les exclues. Elle sert à réimporter le registre. Pour lire ou transmettre vos comptes, téléchargez plutôt le registre depuis l’onglet Écritures.</p>
    <button type="button" className="secondary-button" disabled={loading || !yearEntries.length} onClick={() => attempt(() => downloadCsv(`sauvegarde-registre-${year}.csv`, serializeAnnualLedgerCsv(year, yearEntries)))}>Sauvegarde réimportable</button>
    {buildings.length > 0 && <div className="ledger-bar">
      <label>Fichier CSV à importer<input type="file" accept=".csv,text/csv" disabled={busy || loading} onChange={(event) => {
        const source = event.currentTarget.files?.[0];
        event.currentTarget.value = "";
        if (source) read(source);
      }} /></label>
      <BuildingSelect label="Bien des lignes qui n’en précisent pas" buildings={buildings} value={buildingId} onChange={setChosenBuildingId} />
    </div>}
    {file && <>
      <p role="status">{file.preview.rows.length} ligne(s) valide(s), {file.preview.errors.length} erreur(s).</p>
      {!file.preview.canImport && <p>Corrigez les erreurs dans le fichier, puis choisissez-le à nouveau.</p>}
      {file.preview.errors.length > 0 && <ul className="ledger-error">{file.preview.errors.slice(0, PREVIEW_ROWS).map((item, index) => <li key={index}>Enregistrement {item.row} · {item.field} · {item.message}</li>)}</ul>}
      {conflicts > 0 && <p role="alert" className="ledger-error">{conflicts} écriture(s) du fichier existent déjà dans le registre. Retirez-les du fichier avant de l’importer.</p>}
      {file.preview.rows.length > 0 && <RecordTable label="Aperçu de l’import" columns={COLUMNS}>{file.preview.rows.slice(0, PREVIEW_ROWS).map((entry) =>
        <RecordRow key={entry.id} id={`import-${entry.id}`} columns={COLUMNS} cells={entryCells(entry as Entry, ledger)} />)}</RecordTable>}
      {file.preview.rows.length > PREVIEW_ROWS && <p>Aperçu des {PREVIEW_ROWS} premières lignes valides.</p>}
      <div className="button-row">
        <button type="button" disabled={busy || !file.preview.canImport || !file.preview.rows.length || conflicts > 0} onClick={confirm}>Confirmer l’import</button>
        <button type="button" className="secondary-button" onClick={() => setFile(null)}>Annuler l’import</button>
      </div>
    </>}
  </section>;
}
