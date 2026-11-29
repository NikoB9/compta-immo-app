"use client";

import { useEffect, useState, type FormEvent } from "react";

type Unit = { id: string; reference: string; description: string | null; active: boolean };
type Building = {
  workspace_id: string;
  building_id: string;
  building_label: string;
  address_line1: string;
  address_line2: string | null;
  postal_code: string;
  locality: string;
  active: boolean;
  units: Unit[];
};
type Workspace = { workspace_id: string; workspace_name: string; role: "owner" | "administrator" };
type Session = { workspaces: Workspace[]; buildings: Building[] };

async function jsonRequest<T>(url: string, method = "GET", body?: unknown): Promise<T> {
  const response = await fetch(url, {
    method,
    cache: "no-store",
    headers: body === undefined ? undefined : { "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const result = await response.json() as T & { error?: string };
  if (!response.ok) throw new Error(result.error ?? "La requête n’a pas abouti.");
  return result;
}

export default function PropertiesWorkspace() {
  const [session, setSession] = useState<Session | null>(null);
  const [workspaceId, setWorkspaceId] = useState("");
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");

  async function refreshSession() {
    const result = await jsonRequest<Session>("/api/auth/session");
    setSession(result);
    setWorkspaceId((current) => result.workspaces.some((workspace) => workspace.workspace_id === current)
      ? current
      : result.workspaces[0]?.workspace_id ?? "");
  }

  useEffect(() => {
    const controller = new AbortController();
    fetch("/api/auth/session", { cache: "no-store", signal: controller.signal })
      .then(async (response) => {
        const result = await response.json() as Session & { error?: string };
        if (!response.ok) throw new Error(result.error ?? "Impossible de charger votre espace.");
        setSession(result);
        setWorkspaceId(result.workspaces[0]?.workspace_id ?? "");
      })
      .catch((cause: unknown) => {
        if (cause instanceof DOMException && cause.name === "AbortError") return;
        setError(cause instanceof Error ? cause.message : "Impossible de charger votre espace.");
      })
      .finally(() => setLoading(false));
    return () => controller.abort();
  }, []);

  async function createBuilding(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const formElement = event.currentTarget;
    const data = new FormData(formElement);
    setSaving(true);
    setError("");
    setMessage("");
    try {
      await jsonRequest("/api/buildings", "POST", {
        workspaceId,
        label: data.get("label"),
        addressLine1: data.get("addressLine1"),
        addressLine2: data.get("addressLine2"),
        postalCode: data.get("postalCode"),
        locality: data.get("locality"),
      });
      formElement.reset();
      await refreshSession();
      setMessage("Adresse ajoutée. Vous pouvez maintenant créer ses lots.");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "L’adresse n’a pas pu être ajoutée.");
    } finally {
      setSaving(false);
    }
  }

  async function createUnit(event: FormEvent<HTMLFormElement>, buildingId: string) {
    event.preventDefault();
    const formElement = event.currentTarget;
    const data = new FormData(formElement);
    setSaving(true);
    setError("");
    setMessage("");
    try {
      await jsonRequest(`/api/buildings/${encodeURIComponent(buildingId)}/units`, "POST", {
        unitRef: data.get("unitRef"),
        description: data.get("description"),
      });
      formElement.reset();
      await refreshSession();
      setMessage("Lot ajouté.");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Le lot n’a pas pu être ajouté.");
    } finally {
      setSaving(false);
    }
  }

  async function updateBuilding(event: FormEvent<HTMLFormElement>, buildingId: string) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    setSaving(true); setError(""); setMessage("");
    try {
      await jsonRequest(`/api/buildings/${encodeURIComponent(buildingId)}`, "PATCH", {
        action: "update", label: data.get("label"), addressLine1: data.get("addressLine1"),
        addressLine2: data.get("addressLine2"), postalCode: data.get("postalCode"), locality: data.get("locality"),
      });
      await refreshSession();
      setMessage("Bien modifié. Les écritures et pièces restent rattachées à cette adresse.");
    } catch (cause) { setError(cause instanceof Error ? cause.message : "Le bien n’a pas pu être modifié."); }
    finally { setSaving(false); }
  }

  async function setBuildingActive(building: Building) {
    if (building.active && !window.confirm(`Archiver « ${building.building_label} » ? Ses écritures, factures et chantiers archivés seront conservés.`)) return;
    setSaving(true); setError(""); setMessage("");
    try {
      await jsonRequest(`/api/buildings/${encodeURIComponent(building.building_id)}`, "PATCH", { action: building.active ? "archive" : "restore" });
      await refreshSession();
      setMessage(building.active ? "Bien archivé. Son historique est conservé." : "Bien réactivé.");
    } catch (cause) { setError(cause instanceof Error ? cause.message : "Le statut du bien n’a pas pu être modifié."); }
    finally { setSaving(false); }
  }

  async function updateUnit(event: FormEvent<HTMLFormElement>, buildingId: string, unitId: string) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    setSaving(true); setError(""); setMessage("");
    try {
      await jsonRequest(`/api/buildings/${encodeURIComponent(buildingId)}/units/${encodeURIComponent(unitId)}`, "PATCH", {
        action: "update", unitRef: data.get("unitRef"), description: data.get("description"),
      });
      await refreshSession();
      setMessage("Lot modifié. Son historique est conservé.");
    } catch (cause) { setError(cause instanceof Error ? cause.message : "Le lot n’a pas pu être modifié."); }
    finally { setSaving(false); }
  }

  async function setUnitActive(buildingId: string, unit: Unit) {
    if (unit.active && !window.confirm(`Archiver le lot « ${unit.reference} » ? Son historique sera conservé.`)) return;
    setSaving(true); setError(""); setMessage("");
    try {
      await jsonRequest(`/api/buildings/${encodeURIComponent(buildingId)}/units/${encodeURIComponent(unit.id)}`, "PATCH", { action: unit.active ? "archive" : "restore" });
      await refreshSession();
      setMessage(unit.active ? "Lot archivé. Son historique est conservé." : "Lot réactivé.");
    } catch (cause) { setError(cause instanceof Error ? cause.message : "Le statut du lot n’a pas pu être modifié."); }
    finally { setSaving(false); }
  }

  if (loading) return <p role="status">Chargement de vos biens…</p>;
  if (error && !session) return <p role="alert" className="ledger-error">{error}</p>;
  if (!session?.workspaces.length) return <section className="ledger-panel">
    <h2>Aucun espace propriétaire associé à ce compte.</h2>
    <p>La gestion des biens est réservée aux propriétaires et administrateurs de l’espace.</p>
  </section>;

  const workspaceBuildings = session.buildings.filter((building) => building.workspace_id === workspaceId);

  return (
    <>
      {error && <p role="alert" className="ledger-error">{error}</p>}
      {message && <p role="status">{message}</p>}
      {session.workspaces.length > 1 && <label className="properties-workspace-select">Espace de travail
        <select value={workspaceId} disabled={saving} onChange={(event) => setWorkspaceId(event.target.value)}>
          {session.workspaces.map((workspace) => <option key={workspace.workspace_id} value={workspace.workspace_id}>{workspace.workspace_name}</option>)}
        </select>
      </label>}

      <section className="ledger-panel" aria-labelledby="add-building-title">
        <h2 id="add-building-title">Ajouter une adresse</h2>
        <form className="properties-form" onSubmit={createBuilding}>
          <label>Nom ou repère du bien<input name="label" maxLength={160} required placeholder="Maison, immeuble…" /></label>
          <label>Adresse<input name="addressLine1" autoComplete="address-line1" maxLength={240} required /></label>
          <label>Complément d’adresse (facultatif)<input name="addressLine2" autoComplete="address-line2" maxLength={240} /></label>
          <div className="initial-setup-address-row">
            <label>Code postal<input name="postalCode" autoComplete="postal-code" maxLength={24} required /></label>
            <label>Commune<input name="locality" autoComplete="address-level2" maxLength={120} required /></label>
          </div>
          <button disabled={saving || !workspaceId}>{saving ? "Enregistrement…" : "Ajouter cette adresse"}</button>
        </form>
      </section>

      <section aria-labelledby="buildings-title">
        <h2 id="buildings-title">Adresses enregistrées</h2>
        {workspaceBuildings.length === 0 ? <p>Aucune adresse pour le moment. Ajoutez-en une ci-dessus pour commencer.</p> : (
          <div className="properties-grid">
            {workspaceBuildings.map((building) => (
              <article className="ledger-panel property-card" key={building.building_id}>
                <h3>{building.building_label} {!building.active && <span className="status-badge">Archivé</span>}</h3>
                <p>{building.address_line1}{building.address_line2 ? `, ${building.address_line2}` : ""}, {building.postal_code} {building.locality}</p>
                <details className="property-edit">
                  <summary>Modifier l’adresse ou le nom</summary>
                  <form className="property-unit-form" onSubmit={(event) => void updateBuilding(event, building.building_id)}>
                    <label>Nom ou repère<input name="label" defaultValue={building.building_label} maxLength={160} required /></label>
                    <label>Adresse<input name="addressLine1" defaultValue={building.address_line1} maxLength={240} required /></label>
                    <label>Complément<input name="addressLine2" defaultValue={building.address_line2 ?? ""} maxLength={240} /></label>
                    <div className="initial-setup-address-row"><label>Code postal<input name="postalCode" defaultValue={building.postal_code} maxLength={24} required /></label><label>Commune<input name="locality" defaultValue={building.locality} maxLength={120} required /></label></div>
                    <button disabled={saving}>{saving ? "Enregistrement…" : "Enregistrer les modifications"}</button>
                  </form>
                </details>
                <button type="button" className="secondary-button" disabled={saving} onClick={() => void setBuildingActive(building)}>{building.active ? "Archiver ce bien" : "Réactiver ce bien"}</button>
                <h4>Lots ({building.units.length})</h4>
                {building.units.length ? <ul className="property-unit-list">
                  {building.units.map((unit) => <li key={unit.id}>
                    <strong>{unit.reference}</strong>{unit.description && <span> — {unit.description}</span>} {!unit.active && <span className="status-badge">Archivé</span>}
                    <details className="property-edit"><summary>Modifier ce lot</summary>
                      <form className="property-unit-form" onSubmit={(event) => void updateUnit(event, building.building_id, unit.id)}>
                        <label>Référence<input name="unitRef" defaultValue={unit.reference} maxLength={80} required /></label>
                        <label>Description<input name="description" defaultValue={unit.description ?? ""} maxLength={300} /></label>
                        <button disabled={saving}>{saving ? "Enregistrement…" : "Enregistrer"}</button>
                      </form>
                      <button type="button" className="secondary-button" disabled={saving || (!unit.active && !building.active)} onClick={() => void setUnitActive(building.building_id, unit)}>{unit.active ? "Archiver ce lot" : "Réactiver ce lot"}</button>
                    </details>
                  </li>)}
                </ul> : <p>Aucun lot enregistré.</p>}
                {building.active && <form className="property-unit-form" onSubmit={(event) => void createUnit(event, building.building_id)}>
                  <label>Référence du nouveau lot<input name="unitRef" maxLength={80} required placeholder="Ex. Appartement 1" /></label>
                  <label>Description (facultatif)<input name="description" maxLength={300} placeholder="Ex. T2 au premier étage" /></label>
                  <button disabled={saving}>{saving ? "Enregistrement…" : "Ajouter un lot"}</button>
                </form>}
              </article>
            ))}
          </div>
        )}
      </section>
    </>
  );
}
