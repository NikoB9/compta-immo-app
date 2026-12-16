"use client";

import { useEffect, useState } from "react";
import type { FormEvent } from "react";
import { requestJson } from "../request-json";

type Settings = {
  enabled: boolean; mode: "manual" | "automatic"; baseUrl: string | null; model: string | null; instructions: string | null;
  hasOwnKey: boolean; canStoreKey: boolean; server: { host: string; model: string } | null;
  available: boolean; reason: string | null; effective: { host: string; model: string } | null;
};

/** The agent that reads an invoice again when the reading done in the browser is not good enough. */
export default function AiReadingSettings({ workspaceId }: { workspaceId: string }) {
  const [settings, setSettings] = useState<Settings | null>(null);
  const [provider, setProvider] = useState<"server" | "workspace">("server");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");

  useEffect(() => {
    const controller = new AbortController();
    requestJson<Settings>(`/api/admin/ai-reading?workspaceId=${encodeURIComponent(workspaceId)}`, "GET", undefined, controller.signal)
      .then((result) => { setSettings(result); setProvider(result.hasOwnKey || !result.server ? "workspace" : "server"); })
      .catch((cause: unknown) => { if (!controller.signal.aborted) setError(cause instanceof Error ? cause.message : "Réglages indisponibles."); });
    return () => controller.abort();
  }, [workspaceId]);

  async function attempt(task: () => Promise<string>) {
    setBusy(true); setError(""); setMessage("");
    try { setMessage(await task()); }
    catch (cause) { setError(cause instanceof Error ? cause.message : "L’opération n’a pas abouti."); }
    finally { setBusy(false); }
  }

  function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    const text = (name: string) => String(data.get(name) ?? "").trim() || null;
    void attempt(async () => {
      setSettings(await requestJson<Settings>("/api/admin/ai-reading", "PUT", {
        workspaceId, provider, enabled: data.get("enabled") === "on", mode: data.get("mode"),
        baseUrl: text("baseUrl"), apiKey: text("apiKey"), model: text("model"), instructions: text("instructions"),
      }));
      return "Réglages enregistrés. Lancez le test pour vérifier que l’agent répond.";
    });
  }

  const test = () => attempt(async () => {
    const { extractInvoiceWithLiteLLM } = await import("../chantiers/invoice-ocr");
    const result = await extractInvoiceWithLiteLLM(await sampleInvoice(), workspaceId);
    const expected: Array<[string, boolean, string]> = [
      ["numéro", result.invoiceNumber.includes("TEST-2718"), result.invoiceNumber],
      ["date", result.invoiceDate === "2026-03-12", result.invoiceDate],
      ["total", result.totalCents === 4200, result.totalCents === null ? "" : `${result.totalCents / 100} €`],
    ];
    const wrong = expected.filter(([, ok]) => !ok).map(([name, , read]) => `${name} lu « ${read || "rien"} »`);
    if (wrong.length) throw new Error(`L’agent répond, mais lit mal la facture d’essai : ${wrong.join(", ")}. Essayez un autre modèle.`);
    return "L’agent répond et lit correctement la facture d’essai.";
  });

  return <section className="ledger-panel" aria-labelledby="ai-title">
    <h2 id="ai-title">Agent IA de lecture des factures</h2>
    <p>Les factures sont d’abord lues dans le navigateur. L’agent IA prend le relais quand cette lecture est incomplète. Les pages partent alors chez le fournisseur choisi ici.</p>
    {error && <p role="alert" className="ledger-error">{error}</p>}
    {message && <p role="status">{message}</p>}
    {!settings ? !error && <p role="status">Chargement des réglages.</p> : <>
      <p><span className="status-badge">{settings.available ? "Prêt" : "Indisponible"}</span> {settings.effective ? `${settings.effective.model} sur ${settings.effective.host}` : settings.reason}</p>
      <form className="properties-form" key={JSON.stringify(settings)} onSubmit={save}>
        <label className="checkbox-label"><input name="enabled" type="checkbox" defaultChecked={settings.enabled} /> Agent IA activé</label>
        <label>Quand l’utiliser<select name="mode" defaultValue={settings.mode}>
          <option value="manual">Seulement quand je clique</option>
          <option value="automatic">Automatiquement si la lecture locale est incomplète</option>
        </select></label>
        <label>Fournisseur<select value={provider} onChange={(event) => setProvider(event.target.value as typeof provider)}>
          <option value="server">{settings.server ? `Agent du serveur (${settings.server.host})` : "Agent du serveur (non configuré)"}</option>
          <option value="workspace">Mon propre agent</option>
        </select></label>
        {provider === "workspace" && <>
          <label>Adresse de l’agent<input name="baseUrl" type="url" defaultValue={settings.baseUrl ?? ""} placeholder="https://litellm.exemple.fr" required maxLength={500} /></label>
          <label>Clé<input name="apiKey" type="password" autoComplete="off" maxLength={500} placeholder={settings.hasOwnKey ? "Enregistrée. Laissez vide pour la garder." : ""} required={!settings.hasOwnKey} disabled={!settings.canStoreKey} /></label>
          {!settings.canStoreKey && <p className="ledger-error">Le serveur ne peut pas encore chiffrer de clé. Ajoutez SETTINGS_ENCRYPTION_KEY à sa configuration, puis redémarrez-le.</p>}
        </>}
        <label>Modèle<input name="model" defaultValue={settings.model ?? ""} placeholder={provider === "server" ? settings.server?.model : "Modèle qui accepte les images"} required={provider === "workspace"} maxLength={200} /></label>
        <label>Consignes supplémentaires (facultatif)<textarea name="instructions" rows={4} maxLength={2000} defaultValue={settings.instructions ?? ""} placeholder="Exemple : pour ce fournisseur, le numéro de facture commence par FC." /></label>
        <button disabled={busy}>Enregistrer les réglages</button>
      </form>
      <button type="button" className="secondary-button" disabled={busy || !settings.available} onClick={() => void test()}>{busy ? "En cours…" : "Tester avec une facture fictive"}</button>
    </>}
  </section>;
}

/** Draws a fictional invoice, so the test goes through the same path as a real one without sending private data. */
async function sampleInvoice() {
  const canvas = document.createElement("canvas");
  canvas.width = 900; canvas.height = 600;
  const context = canvas.getContext("2d");
  if (!context) throw new Error("Le navigateur ne peut pas préparer la facture d’essai.");
  context.fillStyle = "white"; context.fillRect(0, 0, canvas.width, canvas.height);
  context.fillStyle = "black"; context.font = "32px sans-serif";
  ["ENTREPRISE FICTIVE", "Facture n° TEST-2718", "Date : 12/03/2026", "Peinture blanche 35,00 €", "Total HT 35,00 €", "TVA 20 % 7,00 €", "Total TTC 42,00 €"]
    .forEach((line, index) => context.fillText(line, 60, 80 + index * 70));
  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/png"));
  if (!blob) throw new Error("Le navigateur ne peut pas préparer la facture d’essai.");
  return new File([blob], "facture-essai.png", { type: "image/png" });
}
