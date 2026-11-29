import type { Metadata } from "next";
import { connection } from "next/server";
import SearchWorkspace from "./search-workspace";

export const metadata: Metadata = { title: "Recherche documentaire | Compta Immo" };

export default async function SearchPage() {
  await connection();
  return (
    <main id="main-content" tabIndex={-1} className="page-shell ledger">
      <h1>Recherche documentaire</h1>
      <p role="note">Recherchez dans les factures, leurs textes OCR, les lignes reconnues et les écritures accessibles dans l’espace ou le chantier choisi.</p>
      <SearchWorkspace />
    </main>
  );
}
