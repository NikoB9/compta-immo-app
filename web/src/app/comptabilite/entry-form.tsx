"use client";

import { useState } from "react";
import type { FormEvent } from "react";
import { formatEuroCents, parseEuroToCents } from "../../../../packages/domain/src/money.js";
import { localToday } from "../ledger-format";
import { centsInput, requestJson } from "../request-json";
import { BuildingSelect, defaultBuildingId } from "./building-select";
import type { Entry, Ledger } from "./ledger-types";

function centsOrZero(text: string) {
  try { return parseEuroToCents(text); } catch { return 0; }
}

/** Adds an entry, or corrects the one given. */
export default function EntryForm({ entry, ledger, onClose }: { entry?: Entry; ledger: Ledger; onClose: () => void }) {
  const { year, workspaceId, categories, busy, run } = ledger;
  // Kept while the form is open: saving again after a lost answer must not add a second entry.
  const [id] = useState(() => entry?.id ?? crypto.randomUUID());
  const buildings = ledger.buildings.filter((building) => building.active || building.building_id === entry?.buildingRef);
  const [entryType, setEntryType] = useState(entry?.entryType ?? "expense");
  const [categoryCode, setCategoryCode] = useState(entry?.categoryCode ?? "");
  const [buildingId, setBuildingId] = useState(entry?.buildingRef ?? defaultBuildingId(buildings, ledger.buildingId));
  const [unitRef, setUnitRef] = useState(entry?.unitRef ?? "");
  const [amountText, setAmountText] = useState(entry ? centsInput(entry.amountCents) : "");
  /** null as long as nobody moved the slider: the administrative share then follows the whole amount. */
  const [share, setShare] = useState<number | null>(entry ? entry.administrativeAmountCents ?? entry.amountCents : null);
  const totalCents = centsOrZero(amountText);
  const administrativeCents = Math.min(share ?? totalCents, totalCents);
  const units = buildings.find((building) => building.building_id === buildingId)?.units.filter((unit) => unit.active || unit.reference === entry?.unitRef) ?? [];
  const today = localToday();

  function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    run(async () => {
      const amountCents = parseEuroToCents(amountText);
      if (amountCents === 0) throw new Error("Saisissez un montant supérieur à zéro.");
      await requestJson("/api/accounting/entries", entry ? "PATCH" : "POST", {
        workspaceId,
        entry: {
          id, taxYear: year, occurredOn: String(data.get("date")), entryType,
          amountCents, administrativeAmountCents: administrativeCents, internalOnlyCents: amountCents - administrativeCents,
          description: String(data.get("description")).trim(), currency: "EUR", categoryCode: categoryCode || null,
          buildingRef: buildingId, unitRef: unitRef || null, documentRef: entry?.documentRef ?? null,
        },
      });
      onClose();
      return entry ? "Écriture modifiée. Elle est de nouveau à vérifier." : "Écriture enregistrée.";
    });
  }

  return <form className="ledger-bar" aria-label={entry ? "Modifier l’écriture" : "Nouvelle écriture"} onSubmit={save}>
    <label>Date de paiement ou d’encaissement<input type="date" name="date" min={`${year}-01-01`} max={`${year}-12-31`}
      defaultValue={entry?.occurredOn ?? (today.startsWith(`${year}-`) ? today : undefined)} required autoFocus /></label>
    <label>Type<select value={entryType} onChange={(event) => { setEntryType(event.target.value as Entry["entryType"]); setCategoryCode(""); }}>
      <option value="expense">Dépense</option><option value="income">Recette</option>
    </select></label>
    <label>Libellé<input name="description" defaultValue={entry?.description} required maxLength={2000} /></label>
    {entry?.allocations?.length ? <p>Répartie sur {entry.allocations.length} rubriques : gardez son montant et son type, ou retirez d’abord la répartition.</p>
      : <label>Catégorie (facultatif)<select value={categoryCode} onChange={(event) => setCategoryCode(event.target.value)}>
        <option value="">À classer</option>
        {categories.filter((category) => category.entryType === entryType).map((category) => <option key={category.code} value={category.code}>{category.label}</option>)}
      </select></label>}
    <BuildingSelect buildings={buildings} value={buildingId} onChange={(id) => { setBuildingId(id); setUnitRef(""); }} />
    <label>Appartement (facultatif)<select value={unitRef} onChange={(event) => setUnitRef(event.target.value)}>
      <option value="">Toute l’adresse</option>{units.map((unit) => <option key={unit.id} value={unit.reference}>{unit.reference}</option>)}
    </select></label>
    <label>Total payé (€)<input value={amountText} onChange={(event) => setAmountText(event.target.value)} inputMode="decimal" required maxLength={32} /></label>
    <label>Part administrative : {formatEuroCents(administrativeCents)}<input type="range" min="0" max={totalCents} step="1" value={administrativeCents}
      aria-label="Part administrative dans le total payé" aria-valuetext={formatEuroCents(administrativeCents)} onChange={(event) => setShare(Number(event.target.value))} />
      <small>Frais annexes internes, hors export administratif : {formatEuroCents(totalCents - administrativeCents)}</small></label>
    <div className="button-row">
      <button disabled={busy || !buildingId}>{busy ? "Enregistrement…" : entry ? "Enregistrer la modification" : "Enregistrer l’écriture"}</button>
      <button type="button" className="secondary-button" onClick={onClose}>Annuler</button>
    </div>
  </form>;
}
