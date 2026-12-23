"use client";

import { useRef, useState } from "react";
import type { FormEvent } from "react";
import { formatEuroCents, parseEuroToCents } from "../../../../packages/domain/src/money.js";
import DocumentLink from "../document-link";
import { frenchDate, ledgerUrl } from "../ledger-format";
import { centsInput, requestJson } from "../request-json";
import type { AccountingInvoice, Entry, Ledger, ReviewNote } from "./ledger-types";

const KINDS: Record<ReviewNote["kind"], string> = { omission: "Oubli", input_error: "Erreur de saisie", gap: "Écart avec la déclaration" };
const STATUSES: Record<ReviewNote["status"], string> = { open: "À traiter", carried_forward: "Reporté sur une déclaration ultérieure", closed: "Classé" };

const day = (value: string) => frenchDate(value.slice(0, 10));
/** A person who has since left the workspace is no longer named, but the note stays. */
const author = (name: string | null) => name ?? "une personne retirée de l’espace";

/**
 * The journal of a declared year: what was found after the declaration, without changing the entries that were declared.
 * @param entries and invoices of the year, to link a note to one of them
 */
export default function ReviewNotesTab({ notes, entries, invoices, ledger }: { notes: ReviewNote[]; entries: Entry[]; invoices: AccountingInvoice[]; ledger: Ledger }) {
  const [editing, setEditing] = useState<string | "new" | null>(null);
  const addButton = useRef<HTMLButtonElement>(null);
  const open = notes.filter((note) => note.status === "open").length;
  const close = () => { setEditing(null); addButton.current?.focus(); };

  return <section className="ledger-panel" aria-labelledby="review-notes-title">
    <div className="panel-heading">
      <h2 id="review-notes-title">Revue compta de {ledger.year}</h2>
      <button type="button" ref={addButton} aria-expanded={editing === "new"} onClick={() => setEditing(editing === "new" ? null : "new")}>Ajouter une note</button>
    </div>
    <p>Pour une année déjà déclarée, notez ici un oubli, une erreur de saisie ou un écart entre les pièces et la déclaration, au lieu de modifier les écritures déclarées.
      {notes.length > 0 && ` ${open} note${open > 1 ? "s" : ""} à traiter sur ${notes.length}.`}</p>
    {editing === "new" && <NoteForm entries={entries} invoices={invoices} ledger={ledger} onClose={close} />}
    {notes.length ? <ul className="review-notes">{notes.map((note) => <li key={note.id}>
      <p><span className="status-badge">{KINDS[note.kind]}</span> <span className="status-badge">{STATUSES[note.status]}</span>
        {note.amountCents !== null && <strong> {formatEuroCents(note.amountCents)}</strong>}</p>
      <p className="review-note-body">{note.body}</p>
      {note.entry && <p>Écriture : <a href={ledgerUrl({ tab: "ecritures", year: note.entry.taxYear, row: note.entry.ref, workspaceId: ledger.workspaceId })}>{note.entry.description}</a>{note.entry.taxYear !== ledger.year && ` (${note.entry.taxYear})`}</p>}
      {note.document && <p>Pièce : <DocumentLink id={note.document.id}>{note.document.originalFilename}</DocumentLink></p>}
      <p><small>Notée par {author(note.createdBy)} le {day(note.createdAt)}{note.updatedAt !== note.createdAt && `, modifiée par ${author(note.updatedBy)} le ${day(note.updatedAt)}`}.</small></p>
      {editing === note.id
        ? <NoteForm note={note} entries={entries} invoices={invoices} ledger={ledger} onClose={() => setEditing(null)} />
        : <button type="button" className="secondary-button" aria-label={`Modifier la note : ${note.body.slice(0, 60)}`} onClick={() => setEditing(note.id)}>Modifier</button>}
    </li>)}</ul> : <p>{ledger.loading ? "Chargement des notes…" : `Aucune note pour ${ledger.year}.`}</p>}
  </section>;
}

function NoteForm({ note, entries, invoices, ledger, onClose }: { note?: ReviewNote; entries: Entry[]; invoices: AccountingInvoice[]; ledger: Ledger; onClose: () => void }) {
  const { workspaceId, year, busy, run } = ledger;
  // The year's attachments, and the invoice files of the year, once each.
  const documents = new Map<string, string>();
  for (const entry of entries) for (const file of entry.documents ?? []) documents.set(file.id, file.originalFilename);
  for (const invoice of invoices) documents.set(invoice.documentId, invoice.filename);
  if (note?.document) documents.set(note.document.id, note.document.originalFilename);
  const linkedEntryElsewhere = note?.entry && !entries.some((entry) => entry.id === note.entry?.ref) ? note.entry : null;

  function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    run(async () => {
      const amount = String(data.get("amount")).trim();
      const body = {
        workspaceId, kind: data.get("kind"), status: data.get("status"), body: String(data.get("body")),
        amountCents: amount ? parseEuroToCents(amount) : null,
        entryRef: String(data.get("entryRef")) || null, documentId: String(data.get("documentId")) || null,
      };
      if (note) await requestJson(`/api/accounting/review-notes/${encodeURIComponent(note.id)}`, "PATCH", body);
      else await requestJson("/api/accounting/review-notes", "POST", { ...body, taxYear: year });
      onClose();
      return note ? "Note modifiée." : "Note ajoutée à la revue.";
    });
  }

  return <form className="ledger-bar" aria-label={note ? "Modifier la note" : "Nouvelle note de revue"} onSubmit={save}>
    <label>Type<select name="kind" defaultValue={note?.kind ?? "omission"}>
      {Object.entries(KINDS).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
    </select></label>
    <label>Suite donnée<select name="status" defaultValue={note?.status ?? "open"}>
      {Object.entries(STATUSES).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
    </select></label>
    <label className="wide-field">Constat<textarea name="body" rows={3} required maxLength={4000} defaultValue={note?.body} autoFocus /></label>
    <label>Montant concerné (€, facultatif)<input name="amount" inputMode="decimal" maxLength={32} defaultValue={note?.amountCents ? centsInput(note.amountCents) : ""} /></label>
    <label>Écriture liée (facultatif)<select name="entryRef" defaultValue={note?.entry?.ref ?? ""}>
      <option value="">Aucune</option>
      {linkedEntryElsewhere && <option value={linkedEntryElsewhere.ref}>{linkedEntryElsewhere.description} ({linkedEntryElsewhere.taxYear})</option>}
      {entries.map((entry) => <option key={entry.id} value={entry.id}>{frenchDate(entry.occurredOn)}, {entry.description}, {formatEuroCents(entry.amountCents)}</option>)}
    </select></label>
    <label>Pièce liée (facultatif)<select name="documentId" defaultValue={note?.document?.id ?? ""}>
      <option value="">Aucune</option>
      {[...documents].map(([id, name]) => <option key={id} value={id}>{name}</option>)}
    </select></label>
    <div className="button-row">
      <button disabled={busy}>{busy ? "Enregistrement…" : note ? "Enregistrer la note" : "Ajouter la note"}</button>
      <button type="button" className="secondary-button" onClick={onClose}>Annuler</button>
    </div>
  </form>;
}
