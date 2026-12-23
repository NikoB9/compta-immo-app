"use client";

import { useState } from "react";
import type { FormEvent } from "react";
import ProfileFields, { type ProfileValues } from "../profil/profile-fields";
import SignatureImage, { type SignatureState } from "../profil/signature-image";
import { requestJson } from "../request-json";
import type { Account, Invitation } from "@/server/ledger/people";

type Details = { profile: ProfileValues | null; signature?: SignatureState; history: Array<{ action: string; occurredAt: string; actorName: string | null; projectName: string | null }> };

const ACTIONS: Record<string, string> = {
  initial_owner_setup_completed: "Espace créé", project_invitation_created: "Invitation créée ou renouvelée", project_invitation_revoked: "Invitation révoquée",
  project_invitation_accepted: "Invitation acceptée", project_membership_granted: "Accès donné à un chantier", project_membership_revoked: "Accès retiré d’un chantier",
  user_suspended: "Compte suspendu", user_reactivated: "Compte réactivé", user_profile_updated: "Profil modifié par un administrateur", user_signature_prepared: "Image de signature préparée par un administrateur", user_account_prepared: "Compte préparé avant la première visite",
  workspace_administrator_added: "Nommé administrateur", workspace_administrator_removed: "Rôle d’administrateur retiré", project_mandate_signed: "Mandat signé",
  project_created: "Chantier créé", project_updated: "Chantier modifié", project_movement_created: "Mouvement ajouté", project_movement_cancelled: "Mouvement annulé",
  invoice_payment_created: "Paiement enregistré", invoice_payment_cancelled: "Paiement annulé", supplier_invoice_corrected: "Facture corrigée",
};

function accountState(account: Account) {
  if (!account.active) return "Suspendu";
  const access = Boolean(account.role || account.projects.length);
  if (account.awaitsFirstVisit) {
    return `${account.hasProfile ? "Profil préparé" : "Profil à préparer"}, ${access ? "première visite attendue" : "accès à l’acceptation de l’invitation"}`;
  }
  if (!access) return "Aucun accès";
  if (!account.lastSeenAt) return "Aucune visite enregistrée";
  return account.hasProfile ? "Actif" : "Actif, profil à compléter";
}

export default function UserSheet({ account, workspaceId, viewerRole, invitations, projects, busy, run }: {
  account: Account; workspaceId: string; viewerRole: "owner" | "administrator"; invitations: Invitation[];
  projects: Array<{ id: string; name: string }>; busy: boolean; run: (task: () => Promise<string>) => Promise<boolean>;
}) {
  const [details, setDetails] = useState<Details | null>(null);
  const [error, setError] = useState("");
  const url = `/api/admin/users/${encodeURIComponent(account.id)}`;
  const available = projects.filter((project) => !account.projects.some((item) => item.id === project.id));
  const prepare = account.canPrepare;
  // An account prepared from an invitation only gets its access by accepting it.
  const preparedOnly = prepare && !account.canAdminister;

  async function load() {
    try { setDetails(await requestJson<Details>(`${url}?workspaceId=${encodeURIComponent(workspaceId)}`)); setError(""); }
    catch (cause) { setError(cause instanceof Error ? cause.message : "Fiche indisponible."); }
  }
  async function change(task: () => Promise<string>) {
    if (await run(task)) await load();
  }
  const update = (body: { active: boolean } | { administrator: boolean }, done: string) => change(async () => {
    await requestJson(url, "PATCH", { workspaceId, ...body });
    return done;
  });

  function saveProfile(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const values = Object.fromEntries(new FormData(event.currentTarget).entries());
    void change(async () => {
      await requestJson(`${url}/profile`, "PUT", { workspaceId, ...values });
      return `Profil de ${String(values.displayName)} enregistré.`;
    });
  }

  function addProject(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const projectId = String(new FormData(event.currentTarget).get("projectId"));
    void change(async () => {
      await requestJson(`${url}/projects`, "POST", { workspaceId, projectId });
      return `Accès donné à ${account.displayName}.`;
    });
  }

  const accepted = invitations.find((item) => item.acceptedAt);
  const steps: Array<[string, string | null]> = [
    ...(accepted ? [["Invitation créée", accepted.createdAt], ["Invitation acceptée", accepted.acceptedAt]] as Array<[string, string | null]> : []),
    ["Compte créé", account.createdAt],
    ["Dernière visite", account.lastSeenAt],
  ];
  return <details className="user-sheet" onToggle={(event) => { if (event.currentTarget.open && !details) void load(); }}>
    <summary><strong>{account.displayName}</strong> · {account.email} · {account.role === "owner" ? "Propriétaire" : account.role === "administrator" ? "Administrateur" : "Invité"} <span className="status-badge">{accountState(account)}</span></summary>
    {error && <p role="alert" className="ledger-error">{error}</p>}

    <h3>Inscription</h3>
    <ul>
      {steps.map(([label, date]) => <li key={label}>{label} : {date ? new Date(date).toLocaleString("fr-FR", { dateStyle: "medium", timeStyle: "short" }) : "pas encore"}</li>)}
      <li>Profil : {account.hasProfile ? "renseigné" : "à compléter"}</li>
    </ul>

    <h3>Accès</h3>
    {account.role ? <p>{account.role === "owner" ? "Accès complet à l’espace." : "Accès complet à l’espace, sauf la gestion des administrateurs."}</p> : <>
      {account.projects.length ? <ul>{account.projects.map((project) => <li key={project.id}>{project.name} (lecture seule){" "}
        <button type="button" className="secondary-button" disabled={busy} aria-label={`Retirer ${account.displayName} du chantier ${project.name}`} onClick={() => void change(async () => {
          await requestJson(`/api/projects/${encodeURIComponent(project.id)}/members/${encodeURIComponent(account.id)}`, "DELETE");
          return `Accès au chantier ${project.name} retiré.`;
        })}>Retirer</button></li>)}</ul> : <p>{preparedOnly ? "Aucun chantier : l’accès sera donné quand cette personne acceptera son invitation." : "Aucun chantier."}</p>}
      {available.length > 0 && !preparedOnly && <form className="ledger-bar" onSubmit={addProject}>
        <label>Ajouter un chantier<select name="projectId" required>{available.map((project) => <option key={project.id} value={project.id}>{project.name}</option>)}</select></label>
        <button disabled={busy}>Donner l’accès</button>
      </form>}
    </>}

    {account.canAdminister || prepare ? <>
      {account.canAdminister && <div className="ledger-bar">
        {viewerRole === "owner" && <button type="button" className="secondary-button" disabled={busy} onClick={() => {
          const administrator = account.role !== "administrator";
          if (administrator && !window.confirm(`Nommer ${account.displayName} administrateur ? Cette personne verra et modifiera toute la comptabilité et tous les chantiers de l’espace.`)) return;
          void update({ administrator }, administrator ? `${account.displayName} est administrateur.` : `${account.displayName} n’est plus administrateur.`);
        }}>{account.role === "administrator" ? "Retirer le rôle d’administrateur" : "Nommer administrateur"}</button>}
        <button type="button" className="secondary-button" disabled={busy} onClick={() => {
          if (account.active && !window.confirm(`Suspendre ${account.displayName} ? Cette personne ne pourra plus entrer. Ses accès et son profil sont conservés.`)) return;
          void update({ active: !account.active }, account.active ? `Accès de ${account.displayName} suspendu.` : `Accès de ${account.displayName} rétabli.`);
        }}>{account.active ? "Suspendre le compte" : "Réactiver le compte"}</button>
      </div>}
      <h3>Profil</h3>
      {details ? <>
        <p>{prepare
          ? "Cette personne n’est pas encore venue : préparez son profil et son image de signature. Dès sa première visite, ils lui appartiendront et vous ne pourrez plus les modifier."
          : "Cette personne est déjà venue : son profil lui appartient. Vous le consultez sans pouvoir le modifier."}</p>
        <form className="properties-form" key={JSON.stringify(details.profile)} onSubmit={saveProfile}>
          <fieldset className="profile-lock" disabled={!prepare}>
            <label>Nom affiché<input name="displayName" defaultValue={details.profile?.displayName ?? account.displayName} required maxLength={160} /></label>
            <ProfileFields idPrefix={`user-${account.id}`} profile={details.profile ?? { displayName: account.displayName, addressLine1: null, addressLine2: null, postalCode: null, locality: null, countryCode: "FR", partyStatus: "individual", companyName: null, siret: null }} />
          </fieldset>
          <p>L’adresse e-mail est l’identité de connexion. Pour en changer, invitez la nouvelle adresse puis suspendez l’ancien compte.</p>
          {prepare && <button disabled={busy}>Enregistrer ce profil</button>}
        </form>
        {prepare && <SignatureImage url={`${url}/signature?workspaceId=${encodeURIComponent(workspaceId)}`} subject={account.displayName} idPrefix={`user-${account.id}`}
          state={details.signature ?? { available: false, updatedAt: null }}
          onChange={(signature) => setDetails((current) => current && { ...current, signature })} />}
      </> : <p role="status">Chargement du profil…</p>}
    </> : <p>{account.role === "owner" ? "Le compte du propriétaire ne se modifie pas ici. Chacun gère son propre profil dans la page Profil." : "Ce compte dépend d’un autre administrateur ou d’un autre espace. Vous ne pouvez pas le modifier."}</p>}

    {details && <details>
      <summary>Historique ({details.history.length})</summary>
      {details.history.length ? <ul>{details.history.map((item, index) => <li key={index}>
        {new Date(item.occurredAt).toLocaleString("fr-FR", { dateStyle: "short", timeStyle: "short" })} · {ACTIONS[item.action] ?? item.action.replaceAll("_", " ")}{item.projectName ? ` (${item.projectName})` : ""}{item.actorName ? `, par ${item.actorName}` : ""}
      </li>)}</ul> : <p>Aucun événement.</p>}
    </details>}
  </details>;
}
