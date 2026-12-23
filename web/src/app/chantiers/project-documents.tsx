"use client";

import { useState, type FormEvent } from "react";
import DocumentLink from "../document-link";
import NoticeList, { type Notice } from "../notice-list";
import { DOCUMENT_TYPES, requestJson } from "../request-json";
import { uploadToProject, type ProjectScope } from "./project-movement";

export type ProjectDocument = { id: string; filename: string; addedAt: string; sharedBy: string | null };

/**
 * The project's own files: quotes, plans, photos. Invoices, payment proofs and mandates are listed with their
 * records, and ledger attachments shared with the project are listed apart.
 */
export default function ProjectDocuments({ documents, attachments, scope, canAdd, canEdit, onChanged }: {
  documents: ProjectDocument[]; attachments: Array<{ id: string; filename: string }>; scope: ProjectScope;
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
          await uploadToProject(file, scope);
          done.push({ kind: "success", text: `${file.name} ajouté au chantier.` });
        } catch (cause) { done.push({ kind: "error", text: `${file.name} : ${cause instanceof Error ? cause.message : "envoi impossible."}` }); }
      }
      form.reset();
      return done;
    });
  }

  function remove(file: ProjectDocument) {
    if (!window.confirm(`Retirer « ${file.filename} » du chantier ? Le fichier reste conservé dans les documents privés de l’espace.`)) return;
    void change(async () => {
      await requestJson(`/api/documents/${encodeURIComponent(file.id)}/project`, "DELETE", scope);
      return [{ kind: "success", text: `${file.filename} retiré du chantier.` }];
    });
  }

  return <section className="ledger-panel" aria-labelledby="project-documents-title">
    <h2 id="project-documents-title">Documents du chantier ({documents.length})</h2>
    <p>Devis, plans, photos et autres pièces partagées avec les personnes invitées sur ce chantier. Les factures, justificatifs de paiement et mandats restent dans leur rubrique.</p>
    <NoticeList notices={notices} />
    {canAdd && <form className="ledger-bar" onSubmit={add}>
      <label>Fichiers à ajouter (un ou plusieurs)<input name="documents" type="file" multiple accept={DOCUMENT_TYPES} required disabled={busy} /></label>
      <button disabled={busy}>{busy ? "Envoi…" : "Ajouter au chantier"}</button>
    </form>}
    {documents.length ? <ul className="document-list">{documents.map((file) => <li key={file.id}>
      <DocumentLink id={file.id}>{file.filename}</DocumentLink>
      <small>Ajouté le {new Date(file.addedAt).toLocaleDateString("fr-FR")}{file.sharedBy ? ` par ${file.sharedBy}` : ""}</small>
      {canEdit && <button type="button" className="secondary-button" disabled={busy} aria-label={`Retirer ${file.filename} du chantier`} onClick={() => remove(file)}>Retirer</button>}
    </li>)}</ul> : <p>Aucun document pour ce chantier.</p>}
    {attachments.length > 0 && <>
      <h3>Justificatifs de la comptabilité</h3>
      <ul className="document-list">{attachments.map((file) => <li key={file.id}><DocumentLink id={file.id}>{file.filename}</DocumentLink></li>)}</ul>
    </>}
  </section>;
}
