import type { Metadata } from "next";
import { connection } from "next/server";
import AnnualLedger from "./annual-ledger";

export const metadata: Metadata = { title: "Registre annuel | Compta Immo" };

export default async function AccountingPage() {
  await connection();
  const initialYear = Number(new Intl.DateTimeFormat("fr-FR", { year: "numeric", timeZone: "Europe/Paris" }).format(new Date()));
  return (
    <main id="main-content" tabIndex={-1} className="page-shell ledger">
      <h1>Registre annuel</h1>
      <p role="note">Les écritures sont enregistrées dans l’espace de travail sélectionné. Vérifiez chaque qualification fiscale avant de préparer votre déclaration.</p>
      <AnnualLedger initialYear={initialYear} />
    </main>
  );
}
