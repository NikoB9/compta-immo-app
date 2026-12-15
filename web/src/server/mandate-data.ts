import { LedgerRequestError } from "@/server/ledger/repository";

export function validateMandateData(value: unknown) {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new LedgerRequestError("Contenu du mandat invalide.", 422);
  const data = value as Record<string, unknown>;
  const parties = data.parties as Record<string, unknown> | undefined;
  const project = data.project as Record<string, unknown> | undefined;
  if (data.version !== 2 || !parties || !project || !isText(project.purpose, 1, 1000) || !isText(project.address, 1, 500)) {
    throw new LedgerRequestError("Les informations du mandat sont incomplètes.", 422);
  }
  for (const role of ["mandant", "mandataire"] as const) {
    const party = parties[role] as Record<string, unknown> | undefined;
    if (!party || !isText(party.name, 1, 200) || !isEmail(party.email) || !isText(party.address, 1, 500)
      || (party.partyStatus !== "individual" && party.partyStatus !== "professional")) {
      throw new LedgerRequestError("Les deux parties doivent avoir un nom, une adresse et une adresse e-mail valides.", 422);
    }
    if (party.companyName !== undefined && party.companyName !== null && typeof party.companyName !== "string") {
      throw new LedgerRequestError("La raison sociale est invalide.", 422);
    }
    if (party.siret !== undefined && party.siret !== null && typeof party.siret !== "string") {
      throw new LedgerRequestError("Le SIRET doit contenir 14 chiffres.", 422);
    }
    const companyName = typeof party.companyName === "string" ? party.companyName.trim() : "";
    const siret = typeof party.siret === "string" ? party.siret.trim() : "";
    if (companyName && !isText(companyName, 1, 200)) throw new LedgerRequestError("La raison sociale est invalide.", 422);
    if (siret && !/^\d{14}$/.test(siret)) throw new LedgerRequestError("Le SIRET doit contenir 14 chiffres.", 422);
    if (party.partyStatus === "professional" && (!isText(companyName, 1, 200) || !/^\d{14}$/.test(siret))) {
      throw new LedgerRequestError("Une partie professionnelle doit comporter une raison sociale et un SIRET de 14 chiffres.", 422);
    }
  }
  if (!Number.isSafeInteger(data.amountLimitCents) || Number(data.amountLimitCents) <= 0
    || !Array.isArray(data.authorizedMaterials) || data.authorizedMaterials.length > 100
    || !data.authorizedMaterials.every((item) => isText(item, 1, 300))
    || !isText(data.terms, 1, 3000) || !isDate(data.effectiveOn) || !isDate(data.expiresOn)) {
    throw new LedgerRequestError("Le plafond, les matériaux, les conditions ou les dates du mandat sont invalides.", 422);
  }
  if (String(data.expiresOn) < String(data.effectiveOn)) {
    throw new LedgerRequestError("La fin de validité doit être postérieure au début du mandat.", 422);
  }
  return {
    version: 2,
    parties: Object.fromEntries(["mandant", "mandataire"].map((role) => {
      const party = parties[role] as Record<string, string>;
      return [role, {
        name: party.name.trim(), email: party.email.trim().toLowerCase(), address: party.address.trim(),
        partyStatus: party.partyStatus,
        companyName: party.partyStatus === "professional" ? party.companyName?.trim() || null : null,
        siret: party.partyStatus === "professional" ? party.siret?.trim() || null : null,
      }];
    })),
    project: { purpose: (project.purpose as string).trim(), address: (project.address as string).trim() },
    amountLimitCents: Number(data.amountLimitCents),
    authorizedMaterials: (data.authorizedMaterials as string[]).map((item) => item.trim()),
    terms: (data.terms as string).trim(),
    effectiveOn: data.effectiveOn,
    expiresOn: data.expiresOn,
  };
}

function isText(value: unknown, min: number, max: number): value is string {
  return typeof value === "string" && value.trim().length >= min && value.length <= max && !value.includes("\0");
}

function isEmail(value: unknown) {
  return isText(value, 3, 320) && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value);
}

function isDate(value: unknown) {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00.000Z`);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
}
