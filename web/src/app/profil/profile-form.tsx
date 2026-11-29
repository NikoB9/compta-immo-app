"use client";

import { useEffect, useState } from "react";
import type { FormEvent } from "react";

type Profile = {
  displayName: string; email: string; addressLine1: string | null; addressLine2: string | null;
  postalCode: string | null; locality: string | null; countryCode: string;
  partyStatus: "individual" | "professional"; companyName: string | null; siret: string | null;
};

export default function ProfileForm() {
  const [profile, setProfile] = useState<Profile | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");

  useEffect(() => {
    let active = true;
    fetch("/api/profile", { cache: "no-store" }).then(async (response) => {
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || "Le profil est indisponible.");
      if (active) setProfile(result as Profile);
    }).catch((cause: unknown) => {
      if (active) setError(cause instanceof Error ? cause.message : "Le profil est indisponible.");
    }).finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, []);

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    setSaving(true); setError(""); setMessage("");
    try {
      const response = await fetch("/api/profile", {
        method: "PUT", headers: { "Content-Type": "application/json" }, cache: "no-store",
        body: JSON.stringify(Object.fromEntries(data.entries())),
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || "Enregistrement impossible.");
      setProfile(result as Profile);
      setMessage("Profil enregistré. Il sera proposé dans vos prochains mandats.");
    } catch (cause) { setError(cause instanceof Error ? cause.message : "Enregistrement impossible."); }
    finally { setSaving(false); }
  }

  if (loading) return <p role="status">Chargement du profil…</p>;
  if (!profile) return <p role="alert" className="ledger-error">{error || "Le profil est indisponible."}</p>;

  return <section className="ledger-panel" aria-labelledby="profile-details-title">
    <h2 id="profile-details-title">Identité et coordonnées</h2>
    {error && <p role="alert" className="ledger-error">{error}</p>}
    {message && <p role="status">{message}</p>}
    <form className="properties-form" onSubmit={save}>
      <label>Nom affiché<input name="displayName" defaultValue={profile.displayName} required maxLength={160} /></label>
      <label>E-mail vérifié<input type="email" value={profile.email} readOnly aria-describedby="profile-email-note" /></label>
      <p id="profile-email-note" className="initial-setup-hint">L’adresse de connexion est gérée par le fournisseur d’authentification.</p>
      <fieldset className="profile-fieldset">
        <legend>Adresse de correspondance (facultatif)</legend>
        <label>Adresse<input name="addressLine1" defaultValue={profile.addressLine1 ?? ""} maxLength={200} /></label>
        <label>Complément<input name="addressLine2" defaultValue={profile.addressLine2 ?? ""} maxLength={200} /></label>
        <div className="initial-setup-address-row">
          <label>Code postal<input name="postalCode" defaultValue={profile.postalCode ?? ""} maxLength={20} /></label>
          <label>Ville<input name="locality" defaultValue={profile.locality ?? ""} maxLength={120} /></label>
        </div>
        <label>Pays (code ISO à deux lettres)<input name="countryCode" defaultValue={profile.countryCode || "FR"} pattern="[A-Za-z]{2}" maxLength={2} required /></label>
      </fieldset>
      <label>Statut<select name="partyStatus" defaultValue={profile.partyStatus}>
        <option value="individual">Particulier</option><option value="professional">Professionnel</option>
      </select></label>
      <label>Raison sociale<input name="companyName" defaultValue={profile.companyName ?? ""} maxLength={200} /></label>
      <label>SIRET<input name="siret" defaultValue={profile.siret ?? ""} inputMode="numeric" pattern="[0-9]{14}" maxLength={14} aria-describedby="profile-siret-note" /></label>
      <p id="profile-siret-note" className="initial-setup-hint">Pour un profil professionnel, la raison sociale et le SIRET à 14 chiffres sont requis.</p>
      <button disabled={saving}>{saving ? "Enregistrement…" : "Enregistrer le profil"}</button>
    </form>
  </section>;
}
