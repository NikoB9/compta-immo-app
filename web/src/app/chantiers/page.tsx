import type { Metadata } from "next";
import { connection } from "next/server";
import ProjectWorkspace from "./project-workspace";

export const metadata: Metadata = { title: "Chantiers | Compta Immo" };

export default async function ProjectsPage() {
  await connection();
  return (
    <main id="main-content" tabIndex={-1} className="page-shell ledger">
      <h1>Chantiers et débours</h1>
      <p role="note">Suivez le pot de débours, les factures et les justificatifs. Les soldes sont opérationnels et ne constituent pas une qualification fiscale.</p>
      <ProjectWorkspace />
    </main>
  );
}
