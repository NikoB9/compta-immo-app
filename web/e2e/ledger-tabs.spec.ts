import { expect, test, type Page } from "@playwright/test";

const building = (id: string, label: string) => ({
  workspace_id: "workspace-test", building_id: id, building_label: label, active: true,
  address_line1: "1 rue de test", postal_code: "00000", locality: "Commune fictive",
  units: [{ id: `${id}-unit`, reference: "Appartement A", description: null, active: true }],
});
const entry = (id: string, buildingRef: string, description: string, amountCents: number, reviewStatus = "needs_review") => ({
  id, buildingRef, unitRef: null, occurredOn: "2026-02-01", taxYear: 2026, entryType: "expense", description, amountCents,
  administrativeAmountCents: amountCents, internalOnlyCents: 0, categoryCode: null, reviewStatus, documents: [],
});

async function mockApi(page: Page) {
  await page.route("**/api/**", (route) => {
    const { pathname, searchParams } = new URL(route.request().url());
    if (pathname === "/api/auth/session") return route.fulfill({ json: {
      workspaces: [{ workspace_id: "workspace-test", workspace_name: "Espace fictif" }], projects: [], buildings: [building("one", "Bien un"), building("two", "Bien deux")],
    } });
    if (pathname === "/api/accounting/entries") return route.fulfill({ json: searchParams.get("year") === "2026" ? [
      entry("a", "one", "Assurance fictive", 10_000), entry("b", "two", "Plomberie fictive", 2_550), entry("c", "one", "Saisie par erreur", 99_900, "excluded"),
    ] : [] });
    if (pathname === "/api/accounting/tax-profiles") return route.fulfill({ json: null });
    return route.fulfill({ json: [] });
  });
}

test("tab, year and property live in the address and survive a reload", async ({ page }) => {
  await mockApi(page);
  await page.goto("/comptabilite?annee=2026");
  await expect(page.getByRole("tab", { name: "Écritures" })).toHaveAttribute("aria-selected", "true");
  await expect(page.locator(".totals")).toContainText(/125,50\s€/);
  await expect(page.getByText("1 écriture exclue n’est pas comptée dans ces totaux.")).toBeVisible();

  await page.getByLabel("Bien affiché").selectOption("two");
  await expect(page.locator(".totals")).toContainText(/25,50\s€/);
  await expect(page.getByRole("row", { name: /Assurance fictive/ })).toHaveCount(0);
  await page.getByRole("tab", { name: "Réglages" }).click();
  await expect(page).toHaveURL(/onglet=reglages/);

  await page.reload();
  await expect(page.getByRole("tab", { name: "Réglages" })).toHaveAttribute("aria-selected", "true");
  await expect(page.getByLabel("Bien affiché")).toHaveValue("two");
  await expect(page.getByRole("heading", { name: "Profil fiscal du bien pour 2026" })).toBeVisible();

  await page.goBack();
  await expect(page.getByRole("row", { name: /Plomberie fictive/ })).toBeVisible();
  await page.getByLabel("Année fiscale").fill("2025");
  await expect(page).toHaveURL(/annee=2025/);
  await page.reload();
  await expect(page.getByRole("heading", { name: "Écritures de 2025" })).toBeVisible();
});

test("tabs follow the arrow keys and keep a half-filled form", async ({ page }) => {
  await mockApi(page);
  await page.goto("/comptabilite?annee=2026");
  await page.getByRole("button", { name: "Ajouter une écriture" }).click();
  await page.getByLabel("Libellé").fill("Brouillon fictif");

  await page.getByRole("tab", { name: "Écritures" }).focus();
  await page.keyboard.press("ArrowRight");
  await expect(page.getByRole("tab", { name: "Factures" })).toBeFocused();
  await expect(page.getByRole("tabpanel", { name: "Factures" })).toBeVisible();
  await expect(page.getByRole("tabpanel")).toHaveCount(1);
  await page.keyboard.press("Home");
  await expect(page.getByRole("tab", { name: "Écritures" })).toBeFocused();
  await expect(page.getByLabel("Libellé")).toHaveValue("Brouillon fictif");
});

test("a link can point at one row", async ({ page }) => {
  await mockApi(page);
  await page.goto("/comptabilite?onglet=ecritures&annee=2026&ligne=b");
  await expect(page.getByRole("row", { name: /Plomberie fictive/ })).toBeFocused();
});
