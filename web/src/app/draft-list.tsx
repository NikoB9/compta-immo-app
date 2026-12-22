"use client";

import { useRef, useState, type FormEvent, type ReactNode } from "react";
import { flushSync } from "react-dom";
import type { DuplicateNotice } from "@/server/ledger/duplicates";
import { fileFingerprint } from "./attempt-key";
import DuplicateWarning, { duplicateFrom, isDuplicateConfirmed } from "./duplicate-warning";

/** One sub-form of the list, seeded by its file or by null. A draft picked from a file has the file's fingerprint as id, so a retry after a reload finds its attempt. */
export type Draft<T extends File | null> = { id: string; seed: T };
type DraftNotice = { kind: "success" | "error"; text: string };
/** `touched` is set once the person types in the draft. */
type Entry<T extends File | null> = Draft<T> & { touched: boolean };
type FormEntry = { form: HTMLFormElement; pending?: Promise<void>; busy?: boolean };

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
 * The submission of one sub-form: its saving state, its error and the duplicate the server found.
 * `save` throws the message to show, or returns a duplicate found before sending.
 */
export function useDraftSubmit(slot: DraftSlot, workspaceId: string, failure: string,
  save: (form: HTMLFormElement, confirmDuplicate: boolean) => Promise<DuplicateNotice | void>) {
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [duplicate, setDuplicate] = useState<DuplicateNotice | null>(null);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setSaving(true); setError(""); setDuplicate(null);
    try {
      const found = await save(event.currentTarget, isDuplicateConfirmed(event));
      if (found) setDuplicate(found);
    }
    catch (cause) {
      const found = duplicateFrom(cause);
      if (found) setDuplicate(found);
      else setError(cause instanceof Error ? cause.message : failure);
    }
    finally { setSaving(false); }
  }

  return {
    saving,
    form: { ...slot.bind(submit), onChange: () => setDuplicate(null) },
    feedback: <>
      {error && <p role="alert" className="ledger-error">{error}</p>}
      {duplicate && <DuplicateWarning workspaceId={workspaceId} duplicate={duplicate} busy={saving} onDismiss={() => setDuplicate(null)} />}
    </>,
  };
}

/**
 * A list of independent sub-forms, one per picked file. "Tout enregistrer" submits them one after the other,
 * so they never compete for the same records on the server.
 */
export default function DraftList<T extends File | null>({ picker, empty, title, onSaved, children }: {
  picker: { label: string; accept: string };
  /** Adds a draft without a file. The list then always keeps one draft open. */
  empty?: { label: string; seed: T };
  title: (seed: T) => string;
  onSaved: () => Promise<void>;
  children: (draft: Draft<T>, slot: DraftSlot) => ReactNode;
}) {
  const [drafts, setDrafts] = useState<Entry<T>[]>(() => empty ? [{ id: "empty", seed: empty.seed, touched: false }] : []);
  const [notices, setNotices] = useState<DraftNotice[]>([]);
  const [savingAll, setSavingAll] = useState(false);
  // A removed draft keeps its entry: a new render passes the form again, and only `drafts` lists what to submit.
  const forms = useRef(new Map<string, FormEntry>());

  const emptyDraft = (seed: T): Entry<T> => ({ id: crypto.randomUUID(), seed, touched: false });
  const keepOne = (next: Entry<T>[]) => next.length || !empty ? next : [emptyDraft(empty.seed)];

  function addFiles(files: File[]) {
    setNotices([]);
    setDrafts((current) => {
      // An empty draft nobody typed in gives its place to the files.
      const kept = current.filter((draft) => draft.seed !== null || draft.touched);
      for (const file of files) {
        const id = JSON.stringify(fileFingerprint(file));
        if (!kept.some((draft) => draft.id === id)) kept.push({ id, seed: file as T, touched: false });
      }
      return keepOne(kept);
    });
  }

  const remove = (id: string) => setDrafts((current) => keepOne(current.filter((draft) => draft.id !== id)));

  // A draft submitted alone clears the notices and reloads the page. "Tout enregistrer" keeps every notice and reloads once at the end.
  function slot(draft: Entry<T>, name: string): DraftSlot {
    return {
      bind: (submit) => ({
        ref: (form) => {
          if (!form) return;
          const entry = forms.current.get(draft.id);
          if (entry) entry.form = form; else forms.current.set(draft.id, { form });
        },
        onSubmit: (event) => {
          // A draft already sending is not sent again: "Tout enregistrer" waits for the running save instead.
          if (forms.current.get(draft.id)?.busy) { event.preventDefault(); return; }
          if (!savingAll) setNotices([]);
          const entry: FormEntry = { form: event.currentTarget, busy: true };
          entry.pending = submit(event).finally(() => { entry.busy = false; });
          forms.current.set(draft.id, entry);
        },
        onInput: () => { if (!draft.touched) setDrafts((current) => current.map((item) => item.id === draft.id ? { ...item, touched: true } : item)); },
      }),
      saved: async (notice) => {
        if (!savingAll) await onSaved();
        setNotices((current) => [...current, { ...notice, text: draft.seed !== null ? `${name} : ${notice.text}` : notice.text }]);
        remove(draft.id);
      },
    };
  }

  async function saveAll() {
    // The forms get the handlers that know the batch runs before the first one is submitted.
    flushSync(() => { setNotices([]); setSavingAll(true); });
    const invalid: HTMLFormElement[] = [];
    try {
      for (const { id } of drafts) {
        const form = forms.current.get(id)?.form;
        if (!form) continue;
        if (!form.checkValidity()) { invalid.push(form); continue; }
        form.requestSubmit();
        await forms.current.get(id)?.pending;
      }
      await onSaved();
    } finally {
      setSavingAll(false);
    }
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
    {drafts.map((draft) => {
      const name = title(draft.seed);
      return <div key={draft.id} className="draft" role="group" aria-label={name}>
        {(draft.seed !== null || drafts.length > 1) && <div className="draft-header">
          <strong>{name}</strong>
          <button type="button" className="secondary-button" disabled={savingAll} aria-label={`Retirer ${name}`} onClick={() => remove(draft.id)}>Retirer</button>
        </div>}
        {children(draft, slot(draft, name))}
      </div>;
    })}
    {drafts.length > 1 && <button type="button" disabled={savingAll} onClick={() => void saveAll()}>{savingAll ? "Enregistrement…" : `Tout enregistrer (${drafts.length})`}</button>}
  </>;
}
