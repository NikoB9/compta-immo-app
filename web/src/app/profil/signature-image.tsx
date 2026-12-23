"use client";

import { useState } from "react";
import type { FormEvent } from "react";
import Image from "next/image";
import { requestJson } from "../request-json";

export type SignatureState = { available: boolean; updatedAt: string | null };

/**
 * Adds, previews, replaces and removes a profile signature image at `url`. Without `subject` it is the person's own
 * image; with it, an administrator prepares the image of that person before their first visit.
 */
export default function SignatureImage({ url, state, onChange, subject, idPrefix = "profile" }: {
  url: string; state: SignatureState; onChange: (state: SignatureState) => void; subject?: string; idPrefix?: string;
}) {
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const titleId = `${idPrefix}-signature-title`;

  async function change(task: () => Promise<string>) {
    setSaving(true); setError(""); setMessage("");
    try { setMessage(await task()); }
    catch (cause) { setError(cause instanceof Error ? cause.message : "Enregistrement de l’image impossible."); }
    finally { setSaving(false); }
  }

  function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const data = new FormData(form);
    const file = data.get("signatureImage");
    if (!(file instanceof File) || !file.size) { setError("Choisissez une image à enregistrer."); return; }
    void change(async () => {
      const result = await requestJson<{ updatedAt?: string }>(url, "PUT", data);
      onChange({ available: true, updatedAt: result.updatedAt ?? new Date().toISOString() });
      form.reset();
      return subject
        ? "Image enregistrée. Cette personne choisira de l’utiliser ou non au moment de signer un mandat."
        : "Image enregistrée. Elle ne sera utilisée dans un mandat que si vous le choisissez au moment de signer.";
    });
  }

  function remove() {
    void change(async () => {
      await requestJson(url, "DELETE");
      onChange({ available: false, updatedAt: null });
      return "Image personnelle supprimée du profil. Les copies déjà jointes à des mandats signés sont conservées.";
    });
  }

  const version = `v=${encodeURIComponent(state.updatedAt ?? "current")}`;
  return <section className="profile-signature" aria-labelledby={titleId}>
    <h3 id={titleId}>{subject ? `Image de signature de ${subject}` : "Image personnelle de signature"}</h3>
    <p>{subject
      ? "Cette personne pourra réutiliser cette image en signant un mandat. Son utilisation reste facultative et se choisit au moment de signer."
      : "Enregistrez une image pour la réutiliser lors d’une signature de mandat. Son utilisation reste facultative et doit être choisie explicitement au moment de signer."}</p>
    {error && <p role="alert" className="ledger-error">{error}</p>}
    {message && <p role="status">{message}</p>}
    {state.available && <div className="profile-signature-preview">
      <Image src={`${url}${url.includes("?") ? "&" : "?"}${version}`} alt={subject ? `Aperçu de l’image de signature de ${subject}` : "Aperçu de votre image personnelle de signature"} width={320} height={140} unoptimized />
      <p>Image enregistrée{state.updatedAt ? ` le ${new Date(state.updatedAt).toLocaleString("fr-FR")}` : ""}.</p>
    </div>}
    <form className="properties-form" onSubmit={save}>
      <label>{state.available ? "Remplacer l’image" : "Ajouter une image"}<input name="signatureImage" type="file" accept="image/jpeg,image/png,image/webp" required /></label>
      <p className="initial-setup-hint">JPEG, PNG ou WebP, jusqu’à 5 Mo. L’image sert uniquement d’élément visuel ; elle ne remplace pas le consentement à signer.</p>
      <button disabled={saving}>{saving ? "Enregistrement…" : state.available ? "Enregistrer la nouvelle image" : "Enregistrer l’image"}</button>
      {state.available && <button type="button" className="secondary-button" disabled={saving} onClick={remove}>Supprimer l’image du profil</button>}
    </form>
  </section>;
}
