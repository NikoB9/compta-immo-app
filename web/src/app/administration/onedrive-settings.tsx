"use client";

import { useEffect, useState } from "react";
import type { FormEvent } from "react";
import type { ConnectionDescription } from "@/server/onedrive/connection";
import { requestJson } from "../request-json";

/** The same description, once its dates have travelled as text. */
type Connection = Omit<ConnectionDescription, "run"> & {
  run: (Omit<NonNullable<ConnectionDescription["run"]>, "startedAt" | "finishedAt"> & { startedAt: string; finishedAt: string | null }) | null;
};
type Run = NonNullable<Connection["run"]>;

const API = "/api/admin/onedrive";

/** Copies the accounting to the owner's OneDrive, one way only. */
export default function OneDriveSettings({ workspaceId }: { workspaceId: string }) {
  const [connection, setConnection] = useState<Connection | null>(null);
  const [changing, setChanging] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");

  useEffect(() => {
    const controller = new AbortController();
    readConnection(workspaceId, controller.signal).then(setConnection)
      .catch((cause: unknown) => { if (!controller.signal.aborted) setError(describe(cause)); });
    return () => controller.abort();
  }, [workspaceId]);

  const signIn = changing ? null : connection?.signIn ?? null;
  const running = connection?.run?.state === "running";
  const unfinished = connection?.connected && connection.run !== null && connection.run.state !== "finished";

  useEffect(() => {
    if (!connection || (!signIn && !unfinished)) return;
    const controller = new AbortController();
    const timer = setTimeout(async () => {
      try {
        const next = signIn
          ? await requestJson<Connection>(`${API}/sign-in`, "PUT", { workspaceId }, controller.signal)
          : await readConnection(workspaceId, controller.signal);
        setConnection(next);
        if (signIn && next.connected && !next.signIn) setMessage("OneDrive est connecté. Vous pouvez lancer la première copie.");
      } catch (cause) {
        if (controller.signal.aborted) return;
        setError(describe(cause));
        setConnection(await readConnection(workspaceId, controller.signal).catch(() => ({ ...connection })));
      }
    }, signIn ? (signIn.interval + 1) * 1000 : 3000);
    return () => { clearTimeout(timer); controller.abort(); };
  }, [connection, signIn, unfinished, workspaceId]);

  async function attempt(task: () => Promise<Connection>, done = "") {
    setBusy(true); setError(""); setMessage("");
    try { setConnection(await task()); setMessage(done); }
    catch (cause) { setError(describe(cause)); }
    finally { setBusy(false); }
  }

  function connect(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    void attempt(async () => {
      const next = await requestJson<Connection>(`${API}/sign-in`, "POST", { workspaceId, clientId: String(data.get("clientId")).trim(), authority: data.get("authority") });
      setChanging(false);
      return next;
    });
  }

  const copy = (checkMissing: boolean) => attempt(() => requestJson<Connection>(`${API}/copies`, "POST", { workspaceId, checkMissing }));

  return <section className="ledger-panel" aria-labelledby="onedrive-title">
    <h2 id="onedrive-title">Copie vers OneDrive</h2>
    <p>Le site copie vos factures, vos preuves, vos mandats signés ou importés et, pour chaque année, un registre lisible et une sauvegarde réimportable dans votre OneDrive. La copie va dans un seul sens : rien n’est supprimé dans OneDrive et rien n’en revient.</p>
    {error && <p role="alert" className="ledger-error">{error}</p>}
    {message && <p role="status">{message}</p>}
    {!connection ? !error && <p role="status">Chargement de l’état de la copie.</p>
      : !connection.canConnect ? <p className="ledger-error">Le serveur ne peut pas encore chiffrer la connexion. Ajoutez SETTINGS_ENCRYPTION_KEY à sa configuration, puis redémarrez-le.</p>
      : signIn?.accepted ? <p role="status"><span className="status-badge">En attente</span> Microsoft a accepté l’accès. OneDrive tarde à répondre. Cette page réessaie seule.</p>
      : signIn ? <>
        <p><span className="status-badge">En attente</span> Ouvrez la page de Microsoft, saisissez ce code, puis acceptez l’accès.</p>
        <p><strong className="sign-in-code">{signIn.userCode}</strong></p>
        <p><a href={signIn.url} target="_blank" rel="noreferrer">Ouvrir {new URL(signIn.url).host.replace(/^www\./, "")}{new URL(signIn.url).pathname}</a>. Le code est valable jusqu’à {formatTime(signIn.expiresAt)}. Cette page se met à jour seule.</p>
        <button type="button" className="secondary-button" onClick={() => { setChanging(true); setError(""); }}>Recommencer avec un autre identifiant</button>
      </>
      : connection.connected ? <>
        <p><span className="status-badge">Connecté</span> {connection.accountLabel ?? (connection.authority === "consumers" ? "Compte Microsoft personnel" : "Compte professionnel ou scolaire")}. {connection.copiedFiles} fichier{connection.copiedFiles > 1 ? "s" : ""} dans OneDrive.</p>
        {connection.run ? <LastCopy run={connection.run} /> : <p>Aucune copie n’a encore été faite.</p>}
        <div className="ledger-actions">
          <button type="button" disabled={busy || running} onClick={() => void copy(false)}>{!running ? "Copier maintenant" : connection.run?.message ? "Copie en pause" : "Copie en cours…"}</button>
          {connection.copiedFiles > 0 && <button type="button" className="secondary-button" disabled={busy || running} onClick={() => void copy(true)}>Renvoyer les fichiers manquants</button>}
        </div>
        <label>Quand copier<select value={connection.mode} disabled={busy} onChange={(event) => {
          const mode = event.target.value;
          void attempt(() => requestJson<Connection>(API, "PUT", { workspaceId, mode }), "Fréquence enregistrée.");
        }}>
          <option value="manual">Seulement quand je clique</option>
          <option value="daily">Une fois par jour</option>
        </select></label>
        <p>{connection.mode === "daily"
          ? "Le serveur lance une copie 24 heures après le début de la précédente, même si personne n’ouvre le site. S’il était éteint à ce moment, la copie part environ cinq minutes après son redémarrage."
          : "Rien ne part sans votre clic. Après 90 jours sans copie, Microsoft peut demander de vous reconnecter."}</p>
        <details>
          <summary>Où sont les fichiers et que se passe-t-il si je les modifie ?</summary>
          <ul>
            <li>Ils sont dans le dossier « Applications » de votre OneDrive, puis dans le dossier au nom de votre application, rangés par année et par bien ou chantier.</li>
            <li>Le site ne voit que ce dossier.</li>
            <li>Une pièce modifiée, renommée ou supprimée dans OneDrive reste comme vous l’avez laissée. « Renvoyer les fichiers manquants » remet celles que vous avez supprimées.</li>
            <li>Le registre et la sauvegarde d’une année sont remplacés dès que ses écritures changent dans le site. N’écrivez pas dedans.</li>
            <li>Une pièce supprimée dans le site reste dans OneDrive.</li>
          </ul>
        </details>
        <button type="button" className="secondary-button" disabled={busy} onClick={() => {
          if (window.confirm("Déconnecter OneDrive ? Les fichiers déjà copiés y restent. Le site oublie seulement son accès.")) {
            void attempt(() => requestJson<Connection>(API, "DELETE", { workspaceId }), "OneDrive est déconnecté. Les fichiers copiés y restent.");
          }
        }}>Déconnecter</button>
      </>
      : <>
        {connection.run?.outcome === "reconnect" && <LastCopy run={connection.run} />}
        <SetupSteps />
        <form className="properties-form" onSubmit={connect}>
          <label>Type de compte Microsoft<select name="authority" defaultValue={connection.authority ?? "consumers"}>
            <option value="consumers">Personnel (Outlook, Hotmail, Live)</option>
            <option value="organizations">Professionnel ou scolaire</option>
          </select></label>
          <label>ID d’application (client)<input name="clientId" defaultValue={connection.clientId ?? ""} required autoComplete="off" spellCheck={false} maxLength={40} placeholder="00000000-0000-0000-0000-000000000000" /></label>
          <button disabled={busy}>{busy ? "Demande du code…" : "Connecter"}</button>
        </form>
      </>}
  </section>;
}

function LastCopy({ run }: { run: Run }) {
  const sent = `${run.sent} fichier${run.sent > 1 ? "s" : ""} envoyé${run.sent > 1 ? "s" : ""}`;
  const [label, text] = run.state === "running"
    ? run.message ? ["En pause", `${sent}. La copie reprendra seule.`] : ["En cours", `${sent} sur ${Math.max(run.planned, run.sent)}. Vous pouvez fermer cette page.`]
    : run.state === "interrupted" ? ["Interrompue", `${sent}. Le serveur s’est arrêté pendant la copie. Elle reprend seule en quelques minutes. Sinon, cliquez sur « Copier maintenant ».`]
    : run.outcome === "completed" ? ["À jour", run.sent ? `${sent}.` : "Rien de nouveau à envoyer."]
    : run.outcome === "partial" ? ["Incomplète", `${sent}, ${run.failed} non copié${run.failed > 1 ? "s" : ""}.`]
    : run.outcome === "reconnect" ? ["À reconnecter", `${sent}.`] : ["Échec", `${sent}.`];
  return <div role="status">
    <p><span className="status-badge">{label}</span> Dernière copie le {formatDay(run.finishedAt ?? run.startedAt)} à {formatTime(run.finishedAt ?? run.startedAt)}. {text}</p>
    {run.message && <p className="ledger-error copy-report">{run.message}</p>}
  </div>;
}

function SetupSteps() {
  return <details>
    <summary>Préparer la connexion chez Microsoft (une seule fois)</summary>
    <ol>
      <li>Microsoft demande d’avoir un « annuaire » pour créer une application. Avec un compte personnel, vous n’en avez sans doute pas : créez d’abord un <a href="https://azure.microsoft.com/free" target="_blank" rel="noreferrer">compte Azure gratuit</a>. Microsoft y demande un téléphone et une carte bancaire pour vérifier votre identité.</li>
      <li>Ouvrez <a href="https://entra.microsoft.com" target="_blank" rel="noreferrer">entra.microsoft.com</a> avec ce compte, puis « Entra ID », « Inscriptions d’applications » et « Nouvelle inscription ».</li>
      <li>Donnez un nom, par exemple « Compta Immo ». Ce sera le nom du dossier dans OneDrive.</li>
      <li>Dans « Types de comptes pris en charge », choisissez « Comptes personnels uniquement ». Pour un compte professionnel, choisissez « Plusieurs locataires Entra ID ». Laissez l’adresse de redirection vide, puis cliquez sur « Inscrire ».</li>
      <li>Dans « Authentification », « Paramètres avancés », mettez « Autoriser les flux clients publics » sur « Oui », puis enregistrez.</li>
      <li>Dans « Vue d’ensemble », copiez l’« ID d’application (client) » et collez-le ci-dessous. Aucun mot de passe ni secret n’est nécessaire.</li>
    </ol>
  </details>;
}

function readConnection(workspaceId: string, signal?: AbortSignal) {
  return requestJson<Connection>(`${API}?workspaceId=${encodeURIComponent(workspaceId)}`, "GET", undefined, signal);
}

function describe(cause: unknown) {
  return cause instanceof Error ? cause.message : "L’opération n’a pas abouti.";
}

function formatDay(value: string) {
  return new Date(value).toLocaleDateString("fr-FR");
}

function formatTime(value: string) {
  return new Date(value).toLocaleTimeString("fr-FR", { hour: "2-digit", minute: "2-digit" });
}
