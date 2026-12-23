"use client";

import { useEffect, useState } from "react";
import type { FormEvent } from "react";
import { requestJson } from "../request-json";
import ProfileFields, { type OwnProfile as Profile } from "./profile-fields";
import SignatureImage from "./signature-image";

export default function ProfileForm() {
  const [profile, setProfile] = useState<Profile | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");

  useEffect(() => {
    let active = true;
    requestJson<Profile>("/api/profile").then((result) => {
      if (active) setProfile(result);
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
      const result = await requestJson<Profile>("/api/profile", "PUT", Object.fromEntries(data.entries()));
      setProfile((current) => ({ ...current, ...result }));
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
      <ProfileFields profile={profile} />
      <button disabled={saving}>{saving ? "Enregistrement…" : "Enregistrer le profil"}</button>
    </form>
    <SignatureImage url="/api/profile/signature"
      state={{ available: Boolean(profile.signatureImageAvailable), updatedAt: profile.signatureImageUpdatedAt ?? null }}
      onChange={({ available, updatedAt }) => setProfile((current) => current && { ...current, signatureImageAvailable: available, signatureImageUpdatedAt: updatedAt })} />
  </section>;
}
