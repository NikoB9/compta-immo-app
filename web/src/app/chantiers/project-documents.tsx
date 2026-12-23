"use client";

import { useState, type FormEvent } from "react";
import DocumentLink from "../document-link";
import NoticeList, { type Notice } from "../notice-list";
import { DOCUMENT_TYPES, requestJson } from "../request-json";
import { uploadToProject, type ProjectScope } from "./project-movement";

export type ProjectDocument = { id: string; filename: string; addedAt: string; sharedBy: string | null; removedAt?: string | null };

/**
 * The project's own files: quotes, plans, photos. Invoices, payment proofs and mandates are listed with their
 * records, and ledger attachments shared with the project are listed apart. The owner can put back the
 * documents taken off the project.
 */
export default function ProjectDocuments({ documents, removed, attachments, scope, canAdd, canEdit, onChanged }: {
  documents: ProjectDocument[]; removed: ProjectDocument[]; attachments: Array<{ id: string; filename: string }>; scope: ProjectScope;
  canAdd: boolean; canEdit: boolean; onChanged: () => Promise<void>;
}) {
  const [busy, setBusy] = useState(false);
  const [notices, setNotices] = useState<Notice[]>([]);

  async function change(task: () => Promise<Notice[]>) {
    setBusy(true); setNotices([]);
    try {
      const done = await task();
      await onChanged();
      setNotices(done);
    } catch (cause) { setNotices([{ kind: "error", text: cause instanceof Error ? cause.message : "L’opération n’a pas abouti." }]); }
    finally { setBusy(false); }
  }

  function add(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const files = new FormData(form).getAll("documents").filter((file): file is File => file instanceof File && file.size > 0);
    if (!files.length) return;
    void change(async () => {
      // One file refused does not stop the others.
      const done: Notice[] = [];
      for (const file of files) {
        try {
          await uploadToProject(file, scope, true);
          done.push({ kind: "success", text: `${file.name} ajouté au chantier.` });
        } catch (cause) { done.push({ kind: "error", text: `${file.name} : ${cause instanceof Error ? cause.message : "envoi impossible."}` }); }
      }
      form.reset();
      return done;
    });
  }

  function setRemoved(file: ProjectDocument, takeOff: boolean) {
    if (takeOff && !window.confirm(`Retirer « ${file.filename} » du chantier ? Les personnes invitées ne le verront plus. Il reste conservé et vous pourrez le remettre depuis « Documents retirés ».`)) return;
    void change(async () => {
      await requestJson(`/api/documents/${encodeURIComponent(file.id)}/project`, takeOff ? "DELETE" : "PATCH", scope);
      return [{ kind: "success", text: takeOff ? `${file.filename} retiré du chantier.` : `${file.filename} remis sur le chantier.` }];
    });
  }

  const list = (files: ProjectDocument[], takenOff: boolean) => <ul className="document-list">{files.map((file) => <li key={file.id}>
    <DocumentLink id={file.id}>{file.filename}</DocumentLink>
    <small>{takenOff && file.removedAt ? `Retiré le ${new Date(file.removedAt).toLocaleDateString("fr-FR")}`
      : `Ajouté le ${new Date(file.addedAt).toLocaleDateString("fr-FR")}${file.sharedBy ? ` par ${file.sharedBy}` : ""}`}</small>
    {canEdit && <button type="button" className="secondary-button" disabled={busy} aria-label={takenOff ? `Remettre ${file.filename} sur le chantier` : `Retirer ${file.filename} du chantier`}
      onClick={() => setRemoved(file, !takenOff)}>{takenOff ? "Remettre" : "Retirer"}</button>}
  </li>)}</ul>;

  return <section className="ledger-panel" aria-labelledby="project-documents-title">
    <h2 id="project-documents-title">Documents du chantier ({documents.length})</h2>
    <p>Devis, plans, photos et autres pièces partagées avec les personnes invitées sur ce chantier. Les factures, justificatifs de paiement et mandats restent dans leur rubrique.</p>
    <NoticeList notices={notices} />
    {canAdd && <form className="ledger-bar" onSubmit={add}>
      <label>Fichiers à ajouter (un ou plusieurs)<input name="documents" type="file" multiple accept={DOCUMENT_TYPES} required disabled={busy} /></label>
      <button disabled={busy}>{busy ? "Envoi…" : "Ajouter au chantier"}</button>
    </form>}
    {documents.length ? list(documents, false) : <p>Aucun document pour ce chantier.</p>}
    {canEdit && removed.length > 0 && <details>
      <summary>Documents retirés ({removed.length})</summary>
      <p>Ils ne sont plus visibles des personnes invitées.</p>
      {list(removed, true)}
    </details>}
    {attachments.length > 0 && <>
      <h3>Justificatifs de la comptabilité</h3>
      <ul className="document-list">{attachments.map((file) => <li key={file.id}><DocumentLink id={file.id}>{file.filename}</DocumentLink></li>)}</ul>
    </>}
  </section>;
}
