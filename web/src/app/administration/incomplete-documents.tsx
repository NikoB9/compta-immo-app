"use client";

import { useEffect, useState } from "react";
import type { IncompleteDocument } from "@/server/documents/incomplete-documents";
import { requestJson } from "../request-json";

/** Files cut at 10 MB by an earlier version. Shows nothing when there are none. */
export default function IncompleteDocuments({ workspaceId }: { workspaceId: string }) {
  const [documents, setDocuments] = useState<IncompleteDocument[]>([]);
  const [error, setError] = useState("");

  useEffect(() => {
    const controller = new AbortController();
    requestJson<IncompleteDocument[]>(`/api/admin/incomplete-documents?workspaceId=${encodeURIComponent(workspaceId)}`, "GET", undefined, controller.signal)
      .then(setDocuments)
      .catch((cause: unknown) => { if (!controller.signal.aborted) setError(cause instanceof Error ? cause.message : "Pièces incomplètes indisponibles."); });
    return () => controller.abort();
  }, [workspaceId]);

  if (error) return <p role="alert" className="ledger-error">{error}</p>;
  if (!documents.length) return null;
  return <section className="ledger-panel" aria-labelledby="incomplete-title">
    <h2 id="incomplete-title">Pièces probablement incomplètes, à renvoyer ({documents.length})</h2>
    <p>Une ancienne version du site coupait les fichiers de plus de 10 Mo sans le dire. Ouvrez chaque pièce pour la vérifier. Si elle est coupée, renvoyez le fichier d’origine sous le même nom : elle disparaîtra de cette liste.</p>
    <ul>{documents.map((document) => <li key={document.id}>
      <a href={`/api/documents/${encodeURIComponent(document.id)}`} target="_blank" rel="noreferrer">{document.filename}</a>, ajoutée le {new Date(document.createdAt).toLocaleDateString("fr-FR")}
    </li>)}</ul>
  </section>;
}
