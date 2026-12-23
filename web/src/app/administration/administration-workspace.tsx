"use client";

import { useCallback, useEffect, useState } from "react";
import type { FormEvent } from "react";
import InvitationLink, { type CreatedInvitation } from "../invitation-link";
import { requestJson } from "../request-json";
import { useRefreshOnReturn } from "../use-refresh-on-return";
import AiReadingSettings from "./ai-reading-settings";
import IncompleteDocuments from "./incomplete-documents";
import OneDriveSettings from "./onedrive-settings";
import type { Account, Invitation } from "@/server/ledger/people";
import UserSheet from "./user-sheet";

type Session = {
  workspaces: Array<{ workspace_id: string; workspace_name: string; role: "owner" | "administrator" }>;
  projects: Array<{ project_id: string; workspace_id: string; project_name: string; status: string }>;
};
type People = { accounts: Account[]; invitations: Invitation[] };

const STEPS: Record<Exclude<Invitation["status"], "accepted">, { label: string; hint: string }> = {
  pending: { label: "Lien pas encore ouvert", hint: "Si la personne n’arrive pas à entrer, vérifiez que son adresse est autorisée dans Cloudflare Access." },
  opened: { label: "Connectée, invitation à accepter", hint: "Cloudflare Access l’a laissée entrer. Il lui reste à ouvrir le lien d’invitation et à l’accepter." },
  expired: { label: "Expirée", hint: "Renouvelez l’invitation pour obtenir un nouveau lien." },
  revoked: { label: "Révoquée", hint: "Le lien ne fonctionne plus." },
};

export default function AdministrationWorkspace() {
  const revision = useRefreshOnReturn();
  const [session, setSession] = useState<Session | null>(null);
  const [workspaceId, setWorkspaceId] = useState("");
  const [people, setPeople] = useState<People | null>(null);
  const [created, setCreated] = useState<{ invitation: CreatedInvitation; projectName: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const workspace = session?.workspaces.find((item) => item.workspace_id === workspaceId);
  const projects = session?.projects.filter((item) => item.workspace_id === workspaceId && item.status !== "archived") ?? [];

  useEffect(() => {
    const controller = new AbortController();
    requestJson<Session>("/api/auth/session", "GET", undefined, controller.signal)
      .then((result) => { setSession(result); setWorkspaceId(result.workspaces[0]?.workspace_id ?? ""); })
      .catch((cause: unknown) => { if (!controller.signal.aborted) setError(cause instanceof Error ? cause.message : "Session indisponible."); });
    return () => controller.abort();
  }, []);

  const load = useCallback((signal?: AbortSignal) =>
    requestJson<People>(`/api/admin/users?workspaceId=${encodeURIComponent(workspaceId)}`, "GET", undefined, signal), [workspaceId]);

  useEffect(() => {
    if (!workspaceId) return;
    const controller = new AbortController();
    load(controller.signal).then(setPeople).catch((cause: unknown) => {
      if (!controller.signal.aborted) setError(cause instanceof Error ? cause.message : "Utilisateurs indisponibles.");
    });
    return () => controller.abort();
  }, [load, workspaceId, revision]);

  /** Runs a change, reloads the list, and reports whether it worked. */
  async function run(task: () => Promise<string>) {
    setBusy(true); setError(""); setMessage("");
    try {
      const done = await task();
      setPeople(await load());
      setMessage(done);
      return true;
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "L’opération n’a pas abouti.");
      return false;
    } finally { setBusy(false); }
  }

  const invite = (email: string, projectId: string, projectName: string, renew: boolean) => run(async () => {
    setCreated(null);
    const invitation = await requestJson<CreatedInvitation>(`/api/projects/${encodeURIComponent(projectId)}/invitations`, "POST", { email, renew });
    setCreated({ invitation, projectName });
    return renew ? `Nouveau lien créé pour ${email}. L’ancien ne fonctionne plus.` : `Invitation créée pour ${email}.`;
  });

  async function submitInvitation(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const data = new FormData(form);
    const projectId = String(data.get("projectId"));
    const projectName = projects.find((item) => item.project_id === projectId)?.project_name ?? "";
    if (await invite(String(data.get("email")), projectId, projectName, false)) form.reset();
  }

  if (!session) return error ? <p role="alert" className="ledger-error">{error}</p> : <p role="status">Chargement des utilisateurs.</p>;
  if (!workspace) return <p>Cette page est réservée au propriétaire et aux administrateurs.</p>;

  const open = people?.invitations.filter((item) => item.status !== "accepted") ?? [];
  return <>
    {session.workspaces.length > 1 && <div className="ledger-bar">
      <label>Espace de travail<select value={workspaceId} onChange={(event) => { setPeople(null); setCreated(null); setWorkspaceId(event.target.value); }}>
        {session.workspaces.map((item) => <option key={item.workspace_id} value={item.workspace_id}>{item.workspace_name}</option>)}
      </select></label>
    </div>}
    {error && <p role="alert" className="ledger-error">{error}</p>}
    {message && <p role="status">{message}</p>}
    <IncompleteDocuments key={`incomplete-${workspaceId}`} workspaceId={workspaceId} />

    <section className="ledger-panel" aria-labelledby="invite-title">
      <h2 id="invite-title">Inviter une personne</h2>
      {projects.length ? <form className="ledger-bar" onSubmit={(event) => void submitInvitation(event)}>
        <label>Adresse e-mail<input name="email" type="email" required maxLength={320} /></label>
        <label>Chantier partagé<select name="projectId" required>{projects.map((item) => <option key={item.project_id} value={item.project_id}>{item.project_name}</option>)}</select></label>
        <button disabled={busy}>Créer l’invitation</button>
      </form> : <p>Créez d’abord un chantier. Une invitation donne accès à un chantier précis.</p>}
      {created && <InvitationLink key={created.invitation.invitationUrl} invitation={created.invitation} projectName={created.projectName} />}
      <p>L’application n’envoie pas d’e-mail. Autorisez aussi l’adresse dans Cloudflare Access, qui se règle en dehors du site.</p>
    </section>

    <section className="ledger-panel" aria-labelledby="pending-title">
      <h2 id="pending-title">Inscriptions en cours ({open.filter((item) => item.status === "pending" || item.status === "opened").length})</h2>
      {open.length ? <div className="ledger-table" tabIndex={0} role="region" aria-label="Tableau des inscriptions en cours"><table>
        <thead><tr><th>Personne</th><th>Chantier</th><th>Étape</th><th>Validité</th><th>Action</th></tr></thead>
        <tbody>{open.map((item) => {
          const step = STEPS[item.status as keyof typeof STEPS];
          return <tr key={item.id}>
            <td>{item.email}</td>
            <td>{item.projectName}</td>
            <td><span className="status-badge">{step.label}</span><br /><small>{step.hint}</small></td>
            <td>Créée le {formatDay(item.createdAt)}<br />{item.revokedAt ? `Révoquée le ${formatDay(item.revokedAt)}` : `${item.status === "expired" ? "Expirée" : "Expire"} le ${formatDay(item.expiresAt)}`}</td>
            <td className="ledger-actions">
              <button type="button" disabled={busy} aria-label={`Renouveler l’invitation de ${item.email}`} onClick={() => void invite(item.email, item.projectId, item.projectName, true)}>Renouveler</button>
              {(item.status === "pending" || item.status === "opened") && !people?.accounts.some((account) => account.email === item.email)
                && <button type="button" className="secondary-button" disabled={busy} aria-label={`Préparer le profil de ${item.email}`} onClick={() => {
                  if (!window.confirm(`Créer dès maintenant le compte de ${item.email} pour préparer son profil ? Cette personne aura accès au chantier ${item.projectName} dès sa première connexion, même sans ouvrir le lien.`)) return;
                  void run(async () => {
                    await requestJson(`/api/projects/${encodeURIComponent(item.projectId)}/invitations/${encodeURIComponent(item.id)}`, "POST");
                    return `Compte créé pour ${item.email}, avec l’accès au chantier ${item.projectName}. Ouvrez sa fiche dans « Utilisateurs » pour préparer son profil et son image de signature.`;
                  });
                }}>Préparer le profil</button>}
              {item.status !== "revoked" && <button type="button" className="secondary-button" disabled={busy} aria-label={`Révoquer l’invitation de ${item.email}`} onClick={() => void run(async () => {
                await requestJson(`/api/projects/${encodeURIComponent(item.projectId)}/invitations/${encodeURIComponent(item.id)}`, "DELETE");
                setCreated(null);
                return `Invitation de ${item.email} révoquée.`;
              })}>Révoquer</button>}
            </td>
          </tr>;
        })}</tbody>
      </table></div> : <p>{people ? "Aucune invitation en attente." : "Chargement…"}</p>}
    </section>

    <section className="ledger-panel" aria-labelledby="accounts-title">
      <h2 id="accounts-title">Utilisateurs ({people?.accounts.length ?? "…"})</h2>
      {people?.accounts.map((account) => <UserSheet key={account.id} account={account} workspaceId={workspaceId} viewerRole={workspace.role}
        invitations={people.invitations.filter((item) => item.userId === account.id)}
        projects={projects.map((item) => ({ id: item.project_id, name: item.project_name }))} busy={busy} run={run} />)}
    </section>

    {workspace.role === "owner" && <AiReadingSettings key={workspaceId} workspaceId={workspaceId} />}
    {workspace.role === "owner" && <OneDriveSettings key={`onedrive-${workspaceId}`} workspaceId={workspaceId} />}
  </>;
}

function formatDay(value: string) {
  return new Date(value).toLocaleDateString("fr-FR");
}
