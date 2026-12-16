import type { Metadata } from "next";
import { connection } from "next/server";
import AdministrationWorkspace from "./administration-workspace";

export const metadata: Metadata = { title: "Administration | Compta Immo" };

export default async function AdministrationPage() {
  await connection();
  return (
    <main id="main-content" tabIndex={-1} className="page-shell ledger">
      <h1>Administration</h1>
      <p role="note">Invitez des personnes, suivez leur inscription, gérez leurs accès et réglez l’agent IA qui lit les factures.</p>
      <AdministrationWorkspace />
    </main>
  );
}
