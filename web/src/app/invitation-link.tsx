"use client";

import { useState } from "react";

export type CreatedInvitation = { id: string; email: string; expiresAt: string; invitationUrl: string };

/** The link is shown once: only its fingerprint is stored. */
export default function InvitationLink({ invitation, projectName }: { invitation: CreatedInvitation; projectName: string }) {
  const [copied, setCopied] = useState("");
  async function copy() {
    try { await navigator.clipboard.writeText(invitation.invitationUrl); setCopied("Lien copié."); }
    catch { setCopied("Copie impossible. Sélectionnez le lien et copiez-le manuellement."); }
  }
  const subject = encodeURIComponent(`Invitation au chantier ${projectName}`);
  const body = encodeURIComponent(`Acceptez l’invitation avec ce lien : ${invitation.invitationUrl}`);
  return <div className="ledger-bar">
    <label>Lien à transmettre à {invitation.email}<input readOnly value={invitation.invitationUrl} onFocus={(event) => event.currentTarget.select()} /></label>
    <button type="button" onClick={() => void copy()}>Copier le lien</button>
    <a href={`mailto:${encodeURIComponent(invitation.email)}?subject=${subject}&body=${body}`}>Préparer un e-mail</a>
    <p role="status">{copied || "Ce lien ne sera plus affiché. Il est valable 7 jours et une seule fois."}</p>
  </div>;
}
