export type Building = { workspace_id: string; building_id: string; building_label: string; active: boolean; address_line1: string; address_line2: string | null; postal_code: string; locality: string };
export type Project = { id: string; workspace_id: string; building_id: string; name: string; status: string; can_edit: boolean };
export type ReusableProfile = {
  displayName: string; email: string; addressLine1: string | null; addressLine2: string | null;
  postalCode: string | null; locality: string | null; countryCode: string;
  partyStatus: "individual" | "professional"; companyName: string | null; siret: string | null;
  signatureImageAvailable?: boolean; signatureImageUpdatedAt?: string | null;
};
