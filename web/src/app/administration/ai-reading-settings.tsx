"use client";

import { useEffect, useRef, useState } from "react";
import type { FormEvent } from "react";
import { requestJson } from "../request-json";
import BatchInvoiceReading from "./batch-invoice-reading";

type Settings = {
  enabled: boolean; mode: "manual" | "automatic"; baseUrl: string | null; model: string | null; instructions: string | null;
  hasOwnKey: boolean; canStoreKey: boolean; server: { host: string; model: string } | null;
  available: boolean; reason: string | null; effective: { host: string; model: string } | null;
};

type Provider = "server" | "workspace";
type Model = { id: string; vision: boolean };

/** The agent that reads an invoice again when the reading done in the browser is not good enough. */
export default function AiReadingSettings({ workspaceId }: { workspaceId: string }) {
  const [settings, setSettings] = useState<Settings | null>(null);
  const [provider, setProvider] = useState<Provider>("server");
  const [model, setModel] = useState("");
  const [models, setModels] = useState<Model[] | null>(null);
  const [listing, setListing] = useState(false);
  const listed = useRef(0);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");

  useEffect(() => {
    const controller = new AbortController();
    requestJson<Settings>(`/api/admin/ai-reading?workspaceId=${encodeURIComponent(workspaceId)}`, "GET", undefined, controller.signal)
      .then((result) => {
        const current: Provider = result.hasOwnKey || !result.server ? "workspace" : "server";
        setSettings(result); setProvider(current); setModel(result.model ?? "");
        if (current === "workspace" && !result.hasOwnKey) return;
        // Opening the page only prepares the list. The refresh button reports what goes wrong.
        const turn = ++listed.current;
        void fetchModels(workspaceId, current, result.baseUrl, null, controller.signal)
          .then((found) => { if (turn === listed.current) setModels(found); }).catch(() => undefined);
      })
      .catch((cause: unknown) => { if (!controller.signal.aborted) setError(cause instanceof Error ? cause.message : "Réglages indisponibles."); });
    return () => controller.abort();
  }, [workspaceId]);

  async function attempt(task: () => Promise<string>) {
    setBusy(true); setError(""); setMessage("");
    try { setMessage(await task()); }
    catch (cause) { setError(cause instanceof Error ? cause.message : "L’opération n’a pas abouti."); }
    finally { setBusy(false); }
  }

  /** The list belongs to one address and one key. */
  function forgetModels() { listed.current += 1; setModels(null); setListing(false); }

  async function refreshModels(form: HTMLFormElement) {
    const data = new FormData(form);
    const text = (name: string) => String(data.get(name) ?? "").trim() || null;
    const turn = ++listed.current;
    setListing(true); setError(""); setMessage("");
    try {
      const found = await fetchModels(workspaceId, provider, text("baseUrl"), text("apiKey"));
      if (turn !== listed.current) return;
      setModels(found);
      setMessage(`${found.length} modèle${found.length > 1 ? "s" : ""} disponible${found.length > 1 ? "s" : ""} avec cette clé.`);
    } catch (cause) {
      if (turn !== listed.current) return;
      setModels(null); setError(cause instanceof Error ? cause.message : "La liste des modèles est indisponible.");
    } finally { if (turn === listed.current) setListing(false); }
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
    const [line] = result.lines;
    expected.push(["quantité", line?.quantity === "2", line?.quantity ?? ""], ["prix unitaire", line?.unitPriceCents === 1750, line?.unitPriceCents == null ? "" : `${line.unitPriceCents / 100} €`]);
    const wrong = expected.filter(([, ok]) => !ok).map(([name, , read]) => `${name} lu « ${read || "rien"} »`);
    if (wrong.length) throw new Error(`L’agent répond, mais lit mal la facture d’essai : ${wrong.join(", ")}. Essayez un autre modèle.`);
    return "L’agent répond et lit correctement la facture d’essai.";
  });

  return <><section className="ledger-panel" aria-labelledby="ai-title">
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
        <label>Fournisseur<select value={provider} onChange={(event) => { setProvider(event.target.value as Provider); setModel(""); forgetModels(); }}>
          <option value="server">{settings.server ? `Agent du serveur (${settings.server.host})` : "Agent du serveur (non configuré)"}</option>
          <option value="workspace">Mon propre agent</option>
        </select></label>
        {provider === "workspace" && <>
          <label>Adresse de l’agent<input name="baseUrl" type="url" defaultValue={settings.baseUrl ?? ""} placeholder="https://litellm.exemple.fr" required maxLength={500} onChange={forgetModels} /></label>
          <label>Clé<input name="apiKey" type="password" autoComplete="off" maxLength={500} placeholder={settings.hasOwnKey ? "Enregistrée. Laissez vide pour la garder." : ""} required={!settings.hasOwnKey} disabled={!settings.canStoreKey} onChange={forgetModels} /></label>
          {!settings.canStoreKey && <p className="ledger-error">Le serveur ne peut pas encore chiffrer de clé. Ajoutez SETTINGS_ENCRYPTION_KEY à sa configuration, puis redémarrez-le.</p>}
        </>}
        <label>Modèle{models
          ? <select name="model" value={model} onChange={(event) => setModel(event.target.value)} required={provider === "workspace"}>
            <option value="">{provider === "server" ? `Modèle du serveur (${settings.server?.model})` : "Choisissez un modèle"}</option>
            {model && !models.some(({ id }) => id === model) && <option value={model}>{model} (absent de la liste)</option>}
            {models.map(({ id, vision }) => <option key={id} value={id}>{vision ? `${id} (lit les images)` : id}</option>)}
          </select>
          : <input name="model" value={model} onChange={(event) => setModel(event.target.value)} placeholder={provider === "server" ? settings.server?.model : "Modèle qui accepte les images"} required={provider === "workspace"} maxLength={200} />}
        </label>
        <button type="button" className="secondary-button" disabled={busy || listing} onClick={(event) => { if (event.currentTarget.form) void refreshModels(event.currentTarget.form); }}>{listing ? "Recherche des modèles…" : models ? "Actualiser la liste des modèles" : "Choisir parmi les modèles disponibles"}</button>
        <label>Consignes supplémentaires (facultatif)<textarea name="instructions" rows={4} maxLength={2000} defaultValue={settings.instructions ?? ""} placeholder="Exemple : pour ce fournisseur, le numéro de facture commence par FC." /></label>
        <button disabled={busy}>Enregistrer les réglages</button>
      </form>
      <button type="button" className="secondary-button" disabled={busy || !settings.available} onClick={() => void test()}>{busy ? "En cours…" : "Tester avec une facture fictive"}</button>
    </>}
  </section>
  {/* Next to the settings, so that it follows them as soon as they are saved. */}
  {settings && <BatchInvoiceReading workspaceId={workspaceId} settings={settings} />}</>;
}

function fetchModels(workspaceId: string, provider: Provider, baseUrl: string | null, apiKey: string | null, signal?: AbortSignal) {
  return requestJson<{ models: Model[] }>("/api/admin/ai-reading/models", "POST", { workspaceId, provider, baseUrl, apiKey }, signal).then(({ models }) => models);
}

/** Draws a fictional invoice, so the test goes through the same path as a real one without sending private data. */
async function sampleInvoice() {
  const canvas = document.createElement("canvas");
  canvas.width = 900; canvas.height = 600;
  const context = canvas.getContext("2d");
  if (!context) throw new Error("Le navigateur ne peut pas préparer la facture d’essai.");
  context.fillStyle = "white"; context.fillRect(0, 0, canvas.width, canvas.height);
  context.fillStyle = "black"; context.font = "32px sans-serif";
  ["ENTREPRISE FICTIVE", "Facture n° TEST-2718", "Date : 12/03/2026", "Désignation        Qté    PU HT      Total HT", "Peinture blanche   2    17,50 €    35,00 €", "Total HT 35,00 €", "TVA 20 % 7,00 €", "Total TTC 42,00 €"]
    .forEach((line, index) => context.fillText(line, 60, 70 + index * 62));
  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/png"));
  if (!blob) throw new Error("Le navigateur ne peut pas préparer la facture d’essai.");
  return new File([blob], "facture-essai.png", { type: "image/png" });
}
