"use client";

import { useState, type MouseEvent } from "react";

/** Downloads the archive from the page, so that a refusal is explained here instead of in a page of raw JSON. */
export default function ProjectExportLink({ projectId }: { projectId: string }) {
  const url = `/api/projects/${encodeURIComponent(projectId)}/export`;
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  async function download(event: MouseEvent<HTMLAnchorElement>) {
    event.preventDefault();
    if (busy) return;
    setBusy(true); setError("");
    try {
      const response = await fetch(url, { cache: "no-store" });
      if (!response.ok) {
        const body = await response.json().catch(() => null) as { error?: string } | null;
        throw new Error(body?.error ?? `L’export n’a pas abouti (code ${response.status}). Rechargez la page, puis réessayez.`);
      }
      const link = document.createElement("a");
      link.href = URL.createObjectURL(await response.blob());
      link.download = decodeURIComponent(response.headers.get("content-disposition")?.split("''")[1] ?? "chantier.zip");
      link.click();
      setTimeout(() => URL.revokeObjectURL(link.href), 60_000);
    } catch (cause) {
      setError(cause instanceof TypeError ? "Le site est injoignable. Vérifiez la connexion, puis réessayez." : (cause as Error).message);
    } finally { setBusy(false); }
  }

  return <>
    <p><a href={url} onClick={(event) => void download(event)}>Télécharger l&apos;export complet du chantier (ZIP)</a>{busy && <span role="status"> Préparation de l’archive…</span>}</p>
    {error && <p role="alert" className="ledger-error">{error}</p>}
  </>;
}
