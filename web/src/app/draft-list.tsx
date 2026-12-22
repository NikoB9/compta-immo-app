"use client";

import { useRef, useState, type FormEvent, type ReactNode } from "react";
import { fileFingerprint } from "./attempt-key";

/** One sub-form of the list. A draft picked from a file has the file's fingerprint as id, so a retry after a reload finds its attempt. */
export type Draft<T> = { id: string; seed: T };
export type DraftNotice = { kind: "success" | "error"; text: string };
/** `file` tells a draft picked from a file from an empty one. `touched` is set once the person types in it. */
type Entry<T> = Draft<T> & { file: boolean; touched: boolean };

/** What a sub-form gets from its list. */
export type DraftSlot = {
  /** Spread on the sub-form, so that "Tout enregistrer" submits it and waits for its handler to end. */
  bind: (submit: (event: FormEvent<HTMLFormElement>) => Promise<void>) => {
    ref: (form: HTMLFormElement | null) => void; onSubmit: (event: FormEvent<HTMLFormElement>) => void; onInput: () => void;
  };
  /** The draft is recorded: the page reloads, then the draft leaves the list and its notice shows above it. */
  saved: (notice: DraftNotice) => Promise<void>;
};

/**
 * A list of independent sub-forms, one per picked file. "Tout enregistrer" submits them one after the other,
 * so they never compete for the same records on the server.
 */
export default function DraftList<T>({ picker, fromFile, empty, title, onSaved, children }: {
  picker: { label: string; accept: string };
  fromFile: (file: File) => T;
  /** Adds a draft without a file. The list then always keeps one draft open. */
  empty?: { label: string; seed: T };
  title: (seed: T) => string;
  onSaved: () => Promise<void>;
  children: (draft: Draft<T>, slot: DraftSlot) => ReactNode;
}) {
  const [drafts, setDrafts] = useState<Entry<T>[]>(() => empty ? [{ id: "empty", seed: empty.seed, file: false, touched: false }] : []);
  const [notices, setNotices] = useState<DraftNotice[]>([]);
  const [savingAll, setSavingAll] = useState(false);
  const forms = useRef(new Map<string, HTMLFormElement>());
  const pending = useRef(new Map<string, Promise<void>>());
  // While "Tout enregistrer" runs, each saved draft adds its notice instead of replacing the previous one.
  const batch = useRef(false);

  const emptyDraft = (seed: T): Entry<T> => ({ id: crypto.randomUUID(), seed, file: false, touched: false });
  const keepOne = (next: Entry<T>[]) => next.length || !empty ? next : [emptyDraft(empty.seed)];

  function addFiles(files: File[]) {
    setNotices([]);
    setDrafts((current) => {
      // An empty draft nobody typed in gives its place to the files.
      const kept = current.filter((draft) => draft.file || draft.touched);
      for (const file of files) {
        const id = JSON.stringify(fileFingerprint(file));
        if (!kept.some((draft) => draft.id === id)) kept.push({ id, seed: fromFile(file), file: true, touched: false });
      }
      return keepOne(kept);
    });
  }

  const remove = (id: string) => setDrafts((current) => keepOne(current.filter((draft) => draft.id !== id)));

  function slot(draft: Entry<T>): DraftSlot {
    return {
      bind: (submit) => ({
        ref: (form) => { if (form) forms.current.set(draft.id, form); else forms.current.delete(draft.id); },
        onSubmit: (event) => { pending.current.set(draft.id, submit(event)); },
        onInput: () => { if (!draft.touched) setDrafts((current) => current.map((item) => item.id === draft.id ? { ...item, touched: true } : item)); },
      }),
      saved: async (notice) => {
        await onSaved();
        const named = { ...notice, text: draft.file ? `${title(draft.seed)} : ${notice.text}` : notice.text };
        const append = batch.current;
        setNotices((current) => append ? [...current, named] : [named]);
        remove(draft.id);
      },
    };
  }

  async function saveAll() {
    batch.current = true;
    setNotices([]); setSavingAll(true);
    const invalid: HTMLFormElement[] = [];
    for (const { id } of drafts) {
      const form = forms.current.get(id);
      if (!form) continue;
      if (!form.checkValidity()) { invalid.push(form); continue; }
      form.requestSubmit();
      await pending.current.get(id);
    }
    batch.current = false;
    setSavingAll(false);
    invalid.find((form) => form.isConnected)?.reportValidity();
  }

  const successes = notices.filter((notice) => notice.kind === "success");
  return <>
    {successes.length > 0 && <div role="status">{successes.map((notice, index) => <p key={index}>{notice.text}</p>)}</div>}
    {notices.filter((notice) => notice.kind === "error").map((notice, index) => <p key={index} role="alert" className="ledger-error">{notice.text}</p>)}
    <div className="ledger-bar">
      <label>{picker.label}<input type="file" multiple accept={picker.accept}
        onChange={(event) => { addFiles([...event.currentTarget.files ?? []]); event.currentTarget.value = ""; }} /></label>
      {empty && <button type="button" className="secondary-button" onClick={() => setDrafts((current) => [...current, emptyDraft(empty.seed)])}>{empty.label}</button>}
    </div>
    {drafts.map((draft) => <div key={draft.id} className="draft" role="group" aria-label={title(draft.seed)}>
      {(draft.file || drafts.length > 1) && <div className="draft-header">
        <strong>{title(draft.seed)}</strong>
        <button type="button" className="secondary-button" disabled={savingAll} aria-label={`Retirer ${title(draft.seed)}`} onClick={() => remove(draft.id)}>Retirer</button>
      </div>}
      {children(draft, slot(draft))}
    </div>)}
    {drafts.length > 1 && <button type="button" disabled={savingAll} onClick={() => void saveAll()}>{savingAll ? "Enregistrement…" : `Tout enregistrer (${drafts.length})`}</button>}
  </>;
}
