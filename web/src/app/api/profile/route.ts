import { AccessConfigurationError } from "@/server/auth/cloudflare-access";
import { RequestAuthorizationError, withAuthenticatedActor } from "@/server/auth/authenticated-actor";
import { readUtf8Body, RequestBodyError } from "@/server/http/request-body";
import { LedgerRequestError } from "@/server/ledger/repository";

export const runtime = "nodejs";
const MAX_BODY_BYTES = 8 * 1024;

export async function GET(request: Request) {
  try {
    const profile = await withAuthenticatedActor(request, async (client, identity, actorId) => {
      const result = await client.query(
        `SELECT COALESCE(p.display_name, u.display_name) AS "displayName",
                p.address_line1 AS "addressLine1", p.address_line2 AS "addressLine2",
                p.postal_code AS "postalCode", p.locality, COALESCE(p.country_code, 'FR') AS "countryCode",
                COALESCE(p.party_status, 'individual') AS "partyStatus",
                p.company_name AS "companyName", p.siret,
                (s.user_id IS NOT NULL) AS "signatureImageAvailable",
                s.updated_at AS "signatureImageUpdatedAt"
         FROM app.user_account u
         LEFT JOIN app.user_profile p ON p.user_id = u.id
         LEFT JOIN app.user_signature_asset s ON s.user_id = u.id
         WHERE u.id = $1`, [actorId],
      );
      return { ...result.rows[0], email: identity.email };
    });
    return json(profile);
  } catch (error) { return errorResponse(error); }
}

export async function PUT(request: Request) {
  try {
    const profile = validateProfile(await readBody(request));
    const saved = await withAuthenticatedActor(request, async (client, identity, actorId) => {
      const result = await client.query(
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
         RETURNING display_name AS "displayName", address_line1 AS "addressLine1",
                   address_line2 AS "addressLine2", postal_code AS "postalCode", locality,
                   country_code AS "countryCode", party_status AS "partyStatus",
                   company_name AS "companyName", siret`,
        [actorId, profile.displayName, profile.addressLine1, profile.addressLine2,
          profile.postalCode, profile.locality, profile.countryCode, profile.partyStatus,
          profile.companyName, profile.siret],
      );
      return { ...result.rows[0], email: identity.email };
    });
    return json(saved);
  } catch (error) { return errorResponse(error); }
}

type Profile = {
  displayName: string; addressLine1: string | null; addressLine2: string | null;
  postalCode: string | null; locality: string | null; countryCode: string;
  partyStatus: "individual" | "professional"; companyName: string | null; siret: string | null;
};

function validateProfile(value: Record<string, unknown>): Profile {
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

async function readBody(request: Request) {
  const raw = await readUtf8Body(request, MAX_BODY_BYTES);
  try {
    const value: unknown = JSON.parse(raw);
    if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error();
    return value as Record<string, unknown>;
  } catch { throw new LedgerRequestError("Corps JSON invalide.", 400); }
}

function json(value: unknown, status = 200) { return Response.json(value, { status, headers: { "Cache-Control": "private, no-store" } }); }
function errorResponse(error: unknown) {
  if (error instanceof RequestBodyError || error instanceof LedgerRequestError || error instanceof RequestAuthorizationError) return json({ error: error.message }, error.status);
  if (error instanceof AccessConfigurationError) return json({ error: "Authentication is not configured." }, 503);
  console.error("Profile request failed.");
  return json({ error: "Le profil est indisponible." }, 503);
}
