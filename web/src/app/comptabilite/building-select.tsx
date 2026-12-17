import type { Building } from "./ledger-types";

export function buildingAddress(building: Building) {
  return `${building.building_label}, ${building.address_line1}, ${building.postal_code} ${building.locality}`;
}

export function BuildingSelect({ label = "Bien concerné", buildings, value, onChange }: { label?: string; buildings: Building[]; value: string; onChange: (buildingId: string) => void }) {
  return <label>{label}<select name="buildingId" value={value} required onChange={(event) => onChange(event.target.value)}>
    {buildings.map((building) => <option key={building.building_id} value={building.building_id}>{buildingAddress(building)}</option>)}
  </select></label>;
}

/** New records go to an active property: the one shown on the page, otherwise the first. */
export function defaultBuildingId(buildings: Building[], shownBuildingId: string) {
  const active = buildings.filter((building) => building.active);
  return (active.find((building) => building.building_id === shownBuildingId) ?? active[0])?.building_id ?? "";
}
