export type Building = { workspace_id: string; building_id: string; building_label: string; active: boolean; address_line1: string; address_line2: string | null; postal_code: string; locality: string };
export type Project = { id: string; workspace_id: string; building_id: string; name: string; status: string; can_edit: boolean; pinned?: boolean };
export type { OwnProfile as ReusableProfile } from "../profil/profile-fields";
