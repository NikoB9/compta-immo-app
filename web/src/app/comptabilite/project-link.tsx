import { InvoiceProjectChange } from "../invoice-actions";
import { requestJson } from "../request-json";
import type { Ledger } from "./ledger-types";

type LinkSource = { documentId: string; buildingId?: string | null; invoiceId?: string | null; entryRef?: string; projectId?: string | null };

/** Shares an invoice or a proof with a project, changes the project, or removes the link. */
export default function ProjectLink({ source, ledger: { projects: allProjects, workspaceId, busy, run } }: { source: LinkSource; ledger: Ledger }) {
  const projects = allProjects.filter((project) => project.building_id === source.buildingId && project.status === "active");
  const { projectId, invoiceId } = source;
  const documentUrl = `/api/documents/${encodeURIComponent(source.documentId)}/project`;
  if (projectId) return <div>
    <a href={`/chantiers?projectId=${encodeURIComponent(projectId)}`}>{allProjects.find((project) => project.project_id === projectId)?.project_name ?? "Voir le chantier"}</a>
    {invoiceId ? <InvoiceProjectChange invoiceId={invoiceId} workspaceId={workspaceId} projectId={projectId}
      projects={projects.map((project) => ({ id: project.project_id, name: project.project_name }))} busy={busy} run={run} />
      : <> <button type="button" className="secondary-button" disabled={busy} onClick={() => {
        if (!window.confirm("Retirer ce justificatif du chantier ? Il restera attaché à l’écriture comptable.")) return;
        run(async () => {
          await requestJson(documentUrl, "DELETE", { workspaceId, projectId });
          return "Justificatif retiré du chantier.";
        });
      }}>Retirer du chantier</button></>}
  </div>;
  if (!projects.length) return <small>Aucun chantier actif pour ce bien.</small>;
  return <details>
    <summary>Rattacher au chantier</summary>
    <form className="ledger-bar" onSubmit={(event) => {
      event.preventDefault();
      const target = String(new FormData(event.currentTarget).get("projectId"));
      run(async () => {
        const result = await requestJson<{ payments: number }>(documentUrl, "POST", {
          workspaceId, projectId: target, ...(invoiceId ? { invoiceId } : { entryRef: source.entryRef }),
        });
        return invoiceId ? `Facture rattachée. Paiements repris : ${result.payments}.` : "Justificatif partagé sans créer de mouvement.";
      });
    }}>
      <label>Chantier destinataire<select name="projectId" required defaultValue="" disabled={busy}>
        <option value="">Choisir un chantier</option>
        {projects.map((project) => <option key={project.project_id} value={project.project_id}>{project.project_name}</option>)}
      </select></label>
      <p>{invoiceId
        ? "Les membres du chantier verront la facture, son OCR et ses paiements passés et futurs. Aucune dépense ne sera créée en double."
        : "Les membres du chantier verront ce justificatif. Aucun mouvement ne sera créé."}</p>
      <button disabled={busy}>Confirmer le partage</button>
    </form>
  </details>;
}
