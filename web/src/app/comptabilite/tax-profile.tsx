"use client";

import { useEffect, useState } from "react";
import type { FormEvent } from "react";
import { reviewStatusLabel } from "../ledger-format";
import { requestJson } from "../request-json";
import { BuildingSelect, defaultBuildingId } from "./building-select";
import type { Ledger } from "./ledger-types";

type Profile = { id: string; rentalType: "unfurnished" | "furnished" | "other"; taxRegime: string; status: string };

export default function TaxProfile({ ledger }: { ledger: Ledger }) {
  const { workspaceId, year, busy, run } = ledger;
  const buildings = ledger.buildings.filter((building) => building.active);
  const [buildingId, setBuildingId] = useState(defaultBuildingId(buildings, ledger.buildingId));
  const [unitId, setUnitId] = useState("");
  const [loaded, setLoaded] = useState<{ url: string; profile: Profile | null; error?: string } | null>(null);
  const units = buildings.find((building) => building.building_id === buildingId)?.units.filter((unit) => unit.active) ?? [];
  const url = `/api/accounting/tax-profiles?${new URLSearchParams({ workspaceId, buildingId, year: String(year), ...(unitId && { unitId }) })}`;
  const current = loaded?.url === url ? loaded : null;

  useEffect(() => {
    if (!buildingId) return;
    const controller = new AbortController();
    requestJson<Profile | null>(url, "GET", undefined, controller.signal)
      .then((profile) => setLoaded({ url, profile }))
      .catch((cause) => { if (!controller.signal.aborted) setLoaded({ url, profile: null, error: cause instanceof Error ? cause.message : "Profil fiscal indisponible." }); });
    return () => controller.abort();
  }, [buildingId, url]);

  function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    const status = ((event.nativeEvent as SubmitEvent).submitter as HTMLButtonElement | null)?.value === "confirmed" ? "confirmed" : "needs_review";
    run(async () => {
      const profile = await requestJson<Profile>("/api/accounting/tax-profiles", "PUT", {
        workspaceId, buildingId, unitId: unitId || null, year, rentalType: String(data.get("rentalType")), taxRegime: String(data.get("taxRegime")), status,
      });
      setLoaded({ url, profile });
      return status === "confirmed" ? "Profil fiscal confirmé pour l’année." : "Profil fiscal enregistré, à vérifier.";
    });
  }

  return <section className="ledger-panel" aria-labelledby="tax-profile-title">
    <h2 id="tax-profile-title">Profil fiscal du bien pour {year}</h2>
    <p>Il décrit la situation que vous déclarez pour cette année. Il ne calcule pas ce qui est déductible.</p>
    {!buildings.length ? <p>Ajoutez un bien pour renseigner son profil fiscal.</p> : <>
      <div className="ledger-bar">
        <BuildingSelect buildings={buildings} value={buildingId} onChange={(id) => { setBuildingId(id); setUnitId(""); }} />
        <label>Appartement concerné<select value={unitId} onChange={(event) => setUnitId(event.target.value)}>
          <option value="">Adresse entière</option>{units.map((unit) => <option key={unit.id} value={unit.id}>{unit.reference}</option>)}
        </select></label>
      </div>
      {!current ? <p role="status">Chargement du profil fiscal…</p> : current.error ? <p role="alert" className="ledger-error">{current.error}</p> : <>
        <p>Statut : {current.profile ? reviewStatusLabel(current.profile.status).toLowerCase() : "non renseigné"}.</p>
        <form key={`${url}-${current.profile?.id ?? "new"}`} className="ledger-bar" onSubmit={save}>
          <label>Type de location<select name="rentalType" defaultValue={current.profile?.rentalType ?? "unfurnished"}><option value="unfurnished">Location nue</option><option value="furnished">Location meublée</option><option value="other">Autre</option></select></label>
          <label>Régime fiscal déclaré<input name="taxRegime" defaultValue={current.profile?.taxRegime ?? ""} required maxLength={120} placeholder="Ex. régime réel" /></label>
          <div className="button-row">
            <button name="profileAction" value="confirmed" disabled={busy}>Confirmer ce profil</button>
            <button name="profileAction" value="needs_review" className="secondary-button" disabled={busy}>Enregistrer à vérifier</button>
          </div>
        </form>
      </>}
    </>}
  </section>;
}
