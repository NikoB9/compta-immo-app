"use client";

import { useEffect, useRef } from "react";
import type { ReactNode } from "react";

type Column<Key extends string> = { key: Key; label: string };

/**
 * A table on wide screens and one card per row on phones.
 * The roles repeat the native ones, because browsers drop them when CSS turns a table into cards.
 */
export function RecordTable<Key extends string>({ label, columns, children }: { label: string; columns: ReadonlyArray<Column<Key>>; children: ReactNode }) {
  return <table className="records" role="table" aria-label={label}>
    <thead role="rowgroup"><tr role="row">{columns.map((column) => <th key={column.key} role="columnheader" scope="col" className={`record-${column.key}`}>{column.label}</th>)}</tr></thead>
    <tbody role="rowgroup">{children}</tbody>
  </table>;
}

/** @param detail shown under the row while it is open */
export function RecordRow<Key extends string>({ id, columns, cells, linked = false, muted = false, detail = null }: {
  id: string; columns: ReadonlyArray<Column<Key>>; cells: Record<Key, ReactNode>; linked?: boolean; muted?: boolean; detail?: ReactNode;
}) {
  const row = useRef<HTMLTableRowElement>(null);
  useEffect(() => { if (linked) row.current?.focus(); }, [linked]);
  return <>
    <tr ref={row} role="row" data-row={id} tabIndex={linked ? -1 : undefined} className={[linked && "record-linked", muted && "record-muted", detail && "record-open"].filter(Boolean).join(" ") || undefined}>
      {columns.map((column) => <td key={column.key} role="cell" className={`record-${column.key}`}>{cells[column.key]}</td>)}
    </tr>
    {detail && <tr role="row" data-row={id} className="record-detail"><td role="cell" colSpan={columns.length} id={detailId(id)}>{detail}</td></tr>}
  </>;
}

const detailId = (id: string) => `detail-${id}`;

/** Gives the focus to the row's permanent button, when the control that had it is gone. */
export function focusRow(id: string) {
  const button = document.querySelector<HTMLElement>(`[data-row="${CSS.escape(id)}"] .row-more`);
  button?.focus();
  return Boolean(button);
}

/** Opens or closes what a row keeps folded. `row-more` also receives the focus when the button just used disappears. */
export function RowToggle({ id, open, name, children, primary = false, disabled = false, onToggle }: {
  id: string; open: boolean; name: string; children: ReactNode; primary?: boolean; disabled?: boolean; onToggle: () => void;
}) {
  return <button type="button" className={primary ? undefined : "secondary-button row-more"} disabled={disabled} aria-expanded={open}
    aria-controls={open ? detailId(id) : undefined} aria-label={name} onClick={onToggle}>{children}</button>;
}
