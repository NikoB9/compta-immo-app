import type { Metadata } from "next";
import { connection } from "next/server";
import ProfileForm from "./profile-form";

export const metadata: Metadata = { title: "Profil | Compta Immo" };

export default async function ProfilePage() {
  await connection();
  return <main id="main-content" tabIndex={-1} className="page-shell ledger properties-page">
    <h1>Mon profil</h1>
    <p role="note">Ces informations servent à préremplir les nouveaux mandats. Elles restent modifiables dans chaque brouillon. L’e-mail affiché est celui vérifié par la connexion.</p>
    <ProfileForm />
  </main>;
}
