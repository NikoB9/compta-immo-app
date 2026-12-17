"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import type { FormEvent } from "react";
import { requestJson } from "../request-json";
import ProjectDetail from "./project-detail";
import type { Building, Project, ReusableProfile } from "./project-types";

type Session = {
  workspaces: Array<{ workspace_id: string; workspace_name: string }>;
  buildings: Building[];
};

export default function ProjectWorkspace() {
  const [session, setSession] = useState<Session | null>(null);
  const [profile, setProfile] = useState<ReusableProfile | null>(null);
  const [projects, setProjects] = useState<Project[]>([]);
  const [projectId, setProjectId] = useState("");
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const project = projects.find((item) => item.id === projectId);
  const buildings = session?.buildings.filter((building) => building.active) ?? [];

  useEffect(() => {
    const controller = new AbortController();
    const load = <T,>(url: string) => requestJson<T>(url, "GET", undefined, controller.signal);
    Promise.all([
      load<Session>("/api/auth/session"),
      load<Project[]>("/api/projects"),
      // A missing profile only disables the prefilled mandate fields.
      load<ReusableProfile>("/api/profile").catch(() => null),
    ]).then(([nextSession, nextProjects, nextProfile]) => {
      if (controller.signal.aborted) return;
      const requested = new URLSearchParams(window.location.search).get("projectId");
      const initial = nextProjects.find((item) => item.id === requested) ?? nextProjects.find((item) => item.pinned && item.status === "active")
        ?? nextProjects.find((item) => item.status === "active") ?? nextProjects[0];
      setSession(nextSession); setProjects(nextProjects); setProfile(nextProfile); setProjectId(initial?.id ?? "");
      setLoading(false);
    }).catch((cause: unknown) => {
      if (controller.signal.aborted) return;
      setError(cause instanceof Error ? cause.message : "Chantiers indisponibles.");
      setLoading(false);
    });
    return () => controller.abort();
  }, []);

  function select(id: string) {
    setProjectId(id); setMessage("");
    window.history.replaceState(null, "", `?projectId=${encodeURIComponent(id)}`);
  }

  async function togglePin(target: Project) {
    const pinned = !target.pinned;
    setSaving(true); setError(""); setMessage("");
    try {
      await requestJson("/api/projects/pinned", "PUT", { projectId: pinned ? target.id : null });
      setProjects((current) => current.map((item) => ({ ...item, pinned: pinned && item.id === target.id })));
      setMessage(pinned ? `« ${target.name} » s’ouvrira en premier dans l’onglet Chantiers, sur tous vos appareils.` : "Chantier désépinglé.");
    } catch (cause) { setError(cause instanceof Error ? cause.message : "Épinglage impossible."); }
    finally { setSaving(false); }
  }

  async function createProject(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const data = new FormData(form);
    const building = buildings.find((item) => item.building_id === data.get("buildingId"));
    if (!building) return;
    setSaving(true); setError(""); setMessage("");
    try {
      const created = await requestJson<Project>("/api/projects", "POST", {
        workspaceId: building.workspace_id, buildingId: building.building_id, name: String(data.get("name")),
      });
      setProjects((current) => [created, ...current]);
      select(created.id);
      form.reset();
      setMessage(`Chantier « ${created.name} » créé et ouvert ci-dessous.`);
    } catch (cause) { setError(cause instanceof Error ? cause.message : "Création impossible."); }
    finally { setSaving(false); }
  }

  if (loading) return <p role="status">Chargement des chantiers.</p>;
  return (
    <>
      {error && <p role="alert" className="ledger-error">{error}</p>}
      {message && <p role="status">{message}</p>}

      {Boolean(session?.workspaces.length) && (buildings.length > 0 ? <section className="ledger-panel" aria-labelledby="create-project-title">
        <h2 id="create-project-title">Créer un chantier</h2>
        <form className="ledger-bar" onSubmit={createProject}>
          <label>Adresse<select name="buildingId" required>{buildings.map((building) => <option key={building.building_id} value={building.building_id}>{building.building_label} — {building.address_line1}, {building.postal_code} {building.locality}</option>)}</select></label>
          <label>Nom du chantier<input name="name" required maxLength={200} placeholder="Travaux appartement" /></label>
          <button disabled={saving}>{saving ? "Enregistrement…" : "Créer le chantier"}</button>
        </form>
      </section> : <section className="ledger-panel" aria-labelledby="project-needs-building-title">
        <h2 id="project-needs-building-title">Ajoutez une adresse pour commencer</h2>
        <p>Chaque chantier est rattaché à un bien. Enregistrez d’abord une adresse, puis revenez ici pour créer vos chantiers.</p>
        <Link className="ledger-link" href="/biens">Gérer mes biens →</Link>
      </section>)}

      {projects.length > 0 ? <div className="ledger-bar project-picker">
        <label>Chantier affiché<select value={projectId} onChange={(event) => select(event.target.value)}>
          {projects.map((item) => <option key={item.id} value={item.id}>{item.name}{item.status === "active" ? "" : " (clôturé)"}{item.pinned ? " (épinglé)" : ""}</option>)}
        </select></label>
        {project && (project.pinned || project.status === "active") && <button type="button" className="secondary-button" disabled={saving} onClick={() => void togglePin(project)}>
          {project.pinned ? "★ Désépingler" : "☆ Épingler ce chantier"}
        </button>}
      </div> : !error && <p>{session?.workspaces.length ? "Aucun chantier pour le moment." : "Aucun chantier n’est partagé avec ce compte."}</p>}

      {project && <ProjectDetail key={project.id} project={project} projects={projects} profile={profile}
        building={session?.buildings.find((building) => building.building_id === project.building_id)}
        onProjectChange={(next) => setProjects((current) => current.map((item) => item.id === next.id ? { ...item, ...next } : item))} />}
    </>
  );
}
