import type { Metadata } from "next";
import AppNavigation from "./app-navigation";
import "./globals.css";

export const metadata: Metadata = {
  title: "Compta Immo — Votre espace de gestion",
  description: "Un espace privé pour organiser la comptabilité immobilière et le suivi des chantiers.",
  applicationName: "Compta Immo",
  manifest: "/manifest.webmanifest",
};

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html lang="fr">
      <body><a className="skip-link" href="#main-content">Passer au contenu principal</a><AppNavigation />{children}</body>
    </html>
  );
}
