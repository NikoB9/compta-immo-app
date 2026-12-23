import type { ReactNode } from "react";

/** Opens a private document in a new tab, through the preview route that checks who may read it. */
export default function DocumentLink({ id, className, children }: { id: string; className?: string; children: ReactNode }) {
  return <a className={className} href={`/api/documents/${encodeURIComponent(id)}`} target="_blank" rel="noreferrer">{children}</a>;
}
