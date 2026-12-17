"use client";

import Link from "next/link";
import { useEffect, useState } from "react";

type Workspace = { workspace_id: string; workspace_name: string; role: string };
type Summary = {
  pendingInvoices: number;
  pendingInvoiceCents: number;
  ocrToReview: number;
  mandatesToSign: number;
  projectsToReconcile: number;
  ownerOwesMandataryCents: number;
  mandataryOwesOwnerCents: number;
};

const euro = new Intl.NumberFormat("fr-FR", { style: "currency", currency: "EUR" });

export default function DashboardOverview() {
  const [summary, setSummary] = useState<Summary | null>(null);
  const [available, setAvailable] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    const controller = new AbortController();
    async function load() {
      try {
        const sessionResponse = await fetch("/api/auth/session", { cache: "no-store", signal: controller.signal });
        if (!sessionResponse.ok) return;
        const session = await sessionResponse.json() as { workspaces?: Workspace[] };
        const workspaceId = session.workspaces?.[0]?.workspace_id;
        if (!workspaceId) return;
        setAvailable(true);
        const response = await fetch(`/api/dashboard?workspaceId=${encodeURIComponent(workspaceId)}`, {
          cache: "no-store", signal: controller.signal,
        });
        const result = await response.json() as Summary & { error?: string };
        if (!response.ok) throw new Error(result.error ?? "Les indicateurs sont indisponibles.");
        setSummary(result);
      } catch (reason) {
        if (reason instanceof DOMException && reason.name === "AbortError") return;
        setError(reason instanceof Error ? reason.message : "Les indicateurs sont indisponibles.");
      }
    }
    void load();
    return () => controller.abort();
  }, []);

  if (!available && !error) return null;
  const projectBalanceParts = summary ? [
    summary.ownerOwesMandataryCents > 0
      ? `Propriétaire doit ${euro.format(summary.ownerOwesMandataryCents / 100)} au mandataire`
      : "",
    summary.mandataryOwesOwnerCents > 0
      ? `Mandataire doit ${euro.format(summary.mandataryOwesOwnerCents / 100)} au propriétaire`
      : "",
  ].filter(Boolean) : [];

  return (
    <section className="dashboard-overview" aria-labelledby="overview-title" aria-busy={summary === null && !error}>
      <div className="section-heading">
        <div>
          <p className="eyebrow">À SUIVRE</p>
          <h2 id="overview-title">Votre activité</h2>
        </div>
        {summary && <p className="section-aside">Indicateurs opérationnels, sans qualification fiscale.</p>}
      </div>
      {error ? <p className="dashboard-error" role="status">{error}</p> : summary ? (
        <div className="dashboard-grid">
          <article className="dashboard-card">
            <p className="dashboard-label">Factures avec un solde</p>
            <strong>{summary.pendingInvoices}</strong>
            <p>{euro.format(summary.pendingInvoiceCents / 100)} restant dû</p>
            <Link href="/comptabilite?onglet=factures">Voir les factures →</Link>
          </article>
          <article className="dashboard-card">
            <p className="dashboard-label">OCR à vérifier</p>
            <strong>{summary.ocrToReview}</strong>
            <p>Factures ou lignes en attente de revue</p>
            <Link href="/comptabilite?onglet=factures">Ouvrir la comptabilité →</Link>
          </article>
          <article className="dashboard-card">
            <p className="dashboard-label">Mandats à signer</p>
            <strong>{summary.mandatesToSign}</strong>
            <p>Au moins une signature manque</p>
            <Link href="/chantiers">Voir les chantiers →</Link>
          </article>
          <article className="dashboard-card">
            <p className="dashboard-label">Soldes de chantiers</p>
            <strong>{summary.projectsToReconcile}</strong>
            <p>{projectBalanceParts.length ? `${projectBalanceParts.join(" · ")}.` : "Aucun solde opérationnel à régulariser."}</p>
            <Link href="/chantiers">Rapprocher les débours →</Link>
          </article>
        </div>
      ) : <p className="dashboard-loading" role="status">Chargement des indicateurs…</p>}
    </section>
  );
}
