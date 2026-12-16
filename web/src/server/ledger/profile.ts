import "server-only";

import type { PoolClient } from "pg";
import { LedgerRequestError } from "@/server/ledger/repository";

export type Profile = {
  displayName: string; addressLine1: string | null; addressLine2: string | null;
  postalCode: string | null; locality: string | null; countryCode: string;
  partyStatus: "individual" | "professional"; companyName: string | null; siret: string | null;
};

const COLUMNS = `display_name AS "displayName", address_line1 AS "addressLine1", address_line2 AS "addressLine2",
  postal_code AS "postalCode", locality, country_code AS "countryCode", party_status AS "partyStatus",
  company_name AS "companyName", siret`;

/** Row policies decide whether the caller may write this profile: their own, or one they administer. */
export async function saveProfile(client: PoolClient, userId: string, profile: Profile) {
  const result = await client.query<Profile>(
    `INSERT INTO app.user_profile
      (user_id, display_name, address_line1, address_line2, postal_code, locality,
       country_code, party_status, company_name, siret, updated_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, now())
     ON CONFLICT (user_id) DO UPDATE SET
       display_name = EXCLUDED.display_name, address_line1 = EXCLUDED.address_line1,
       address_line2 = EXCLUDED.address_line2, postal_code = EXCLUDED.postal_code,
       locality = EXCLUDED.locality, country_code = EXCLUDED.country_code,
       party_status = EXCLUDED.party_status, company_name = EXCLUDED.company_name,
       siret = EXCLUDED.siret, updated_at = now()
     RETURNING ${COLUMNS}`,
    [userId, profile.displayName, profile.addressLine1, profile.addressLine2,
      profile.postalCode, profile.locality, profile.countryCode, profile.partyStatus,
      profile.companyName, profile.siret],
  );
  return result.rows[0];
}

export async function readProfile(client: PoolClient, userId: string): Promise<Profile | null> {
  const result = await client.query<Profile>(`SELECT ${COLUMNS} FROM app.user_profile WHERE user_id = $1`, [userId]);
  return result.rows[0] ?? null;
}

export function validateProfile(value: Record<string, unknown>): Profile {
  const displayName = optionalText(value.displayName, 160);
  const addressLine1 = optionalText(value.addressLine1, 200);
  const addressLine2 = optionalText(value.addressLine2, 200);
  const postalCode = optionalText(value.postalCode, 20);
  const locality = optionalText(value.locality, 120);
  const countryCode = optionalText(value.countryCode, 2)?.toUpperCase() ?? "FR";
  const companyName = optionalText(value.companyName, 200);
  const siret = optionalText(value.siret, 14);
  if (!displayName || !/^[A-Z]{2}$/.test(countryCode)) throw new LedgerRequestError("Le nom et le pays du profil sont invalides.", 422);
  if ([addressLine1, postalCode, locality].some(Boolean) && ![addressLine1, postalCode, locality].every(Boolean)) {
    throw new LedgerRequestError("Pour enregistrer une adresse, renseignez la rue, le code postal et la ville.", 422);
  }
  if (value.partyStatus !== "individual" && value.partyStatus !== "professional") throw new LedgerRequestError("Choisissez un statut particulier ou professionnel.", 422);
  if (value.partyStatus === "professional" && (!companyName || !siret || !/^\d{14}$/.test(siret))) {
    throw new LedgerRequestError("Un profil professionnel doit comporter une raison sociale et un SIRET de 14 chiffres.", 422);
  }
  if (siret && !/^\d{14}$/.test(siret)) throw new LedgerRequestError("Le SIRET doit contenir 14 chiffres.", 422);
  return { displayName, addressLine1, addressLine2, postalCode, locality, countryCode,
    partyStatus: value.partyStatus,
    companyName: value.partyStatus === "professional" ? companyName : null,
    siret: value.partyStatus === "professional" ? siret : null };
}

function optionalText(value: unknown, maxLength: number): string | null {
  if (typeof value !== "string" || value.trim() === "") return null;
  const normalized = value.trim();
  if (normalized.length > maxLength || normalized.includes("\0")) throw new LedgerRequestError("Un champ du profil dépasse la longueur autorisée.", 422);
  return normalized;
}
