export type ProfileValues = {
  displayName: string; addressLine1: string | null; addressLine2: string | null;
  postalCode: string | null; locality: string | null; countryCode: string;
  partyStatus: "individual" | "professional"; companyName: string | null; siret: string | null;
};

export type OwnProfile = ProfileValues & { email: string; signatureImageAvailable?: boolean; signatureImageUpdatedAt?: string | null };

/** Profile inputs, used by a person for their own profile and by an administrator. */
export default function ProfileFields({ profile, idPrefix = "profile" }: { profile: ProfileValues; idPrefix?: string }) {
  return <>
    <fieldset className="profile-fieldset">
      <legend>Adresse de correspondance (facultatif)</legend>
      <label>Adresse<input name="addressLine1" defaultValue={profile.addressLine1 ?? ""} maxLength={200} /></label>
      <label>Complément<input name="addressLine2" defaultValue={profile.addressLine2 ?? ""} maxLength={200} /></label>
      <div className="initial-setup-address-row">
        <label>Code postal<input name="postalCode" defaultValue={profile.postalCode ?? ""} maxLength={20} /></label>
        <label>Ville<input name="locality" defaultValue={profile.locality ?? ""} maxLength={120} /></label>
      </div>
      <label>Pays (code ISO à deux lettres)<input name="countryCode" defaultValue={profile.countryCode || "FR"} pattern="[A-Za-z]{2}" maxLength={2} required /></label>
    </fieldset>
    <label>Statut<select name="partyStatus" defaultValue={profile.partyStatus}>
      <option value="individual">Particulier</option><option value="professional">Professionnel</option>
    </select></label>
    <label>Raison sociale<input name="companyName" defaultValue={profile.companyName ?? ""} maxLength={200} /></label>
    <label>SIRET<input name="siret" defaultValue={profile.siret ?? ""} inputMode="numeric" pattern="[0-9]{14}" maxLength={14} aria-describedby={`${idPrefix}-siret-note`} /></label>
    <p id={`${idPrefix}-siret-note`} className="initial-setup-hint">Pour un profil professionnel, la raison sociale et le SIRET à 14 chiffres sont requis.</p>
  </>;
}
