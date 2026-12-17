import { AccessConfigurationError } from "@/server/auth/cloudflare-access";
import { RequestAuthorizationError, withAuthenticatedActor } from "@/server/auth/authenticated-actor";
import { logFailure } from "@/server/http/log-failure";
import { readUtf8Body, RequestBodyError } from "@/server/http/request-body";
import { saveProfile, validateProfile } from "@/server/ledger/profile";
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
      return { ...await saveProfile(client, actorId, profile), email: identity.email };
    });
    return json(saved);
  } catch (error) { return errorResponse(error); }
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
  logFailure("Profile request failed.", error);
  return json({ error: "Le profil est indisponible." }, 503);
}
