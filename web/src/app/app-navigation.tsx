"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";

const links = [
  { href: "/", label: "Accueil" },
  { href: "/comptabilite", label: "Comptabilité" },
  { href: "/biens", label: "Biens" },
  { href: "/chantiers", label: "Chantiers" },
  { href: "/recherche", label: "Recherche" },
];

export default function AppNavigation() {
  const pathname = usePathname();
  if (["/configuration-initiale", "/invitations/accept"].includes(pathname)) return null;
  return <div className="app-navigation-shell"><nav className="app-navigation" aria-label="Navigation principale">
    {links.map((item) => <Link key={item.href} href={item.href} aria-current={pathname === item.href ? "page" : undefined}>{item.label}</Link>)}
    <Link href="/administration" aria-current={pathname === "/administration" ? "page" : undefined}>Administration</Link>
    <Link href="/profil" aria-current={pathname === "/profil" ? "page" : undefined}>Profil</Link>
  </nav></div>;
}
