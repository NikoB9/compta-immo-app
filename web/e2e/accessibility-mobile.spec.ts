import { expect, test, type Page } from "@playwright/test";

const session = {
  email: "test@example.invalid",
  workspaces: [{ workspace_id: "workspace-test", workspace_name: "Espace fictif", role: "owner" }],
  projects: [],
  buildings: [{
    workspace_id: "workspace-test",
    building_id: "building-test",
    building_label: "Bien fictif",
    active: true,
    address_line1: "1 rue de test",
    postal_code: "00000",
    locality: "Commune fictive",
    units: [],
  }],
};

const invoice = {
  id: "invoice-test",
  supplierName: "Fournisseur fictif avec un nom assez long pour tester le tableau mobile",
  invoiceNumber: "TEST-2026-001",
  invoiceDate: "2026-12-01",
  totalCents: 12_500,
  paidCents: 0,
  buildingId: "building-test",
  unitId: null,
  unitRef: null,
  documentId: "document-test",
  filename: "facture-fictive-travaux-renovation-document-long.pdf",
  reviewStatus: "needs_review",
  projectId: null,
  projectName: null,
  ocrText: "Texte OCR fictif",
  ocrLines: [],
};

async function mockAccountingApi(page: Page) {
  await page.route("**/api/**", async (route) => {
    const { pathname } = new URL(route.request().url());
    const json = (body: unknown) => route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify(body),
    });

    if (pathname === "/api/auth/session") return json(session);
    if (pathname === "/api/accounting/entries") return json([]);
    if (pathname === "/api/accounting/invoices") return json([invoice]);
    if (pathname === "/api/accounting/categories") return json([]);
    if (pathname === "/api/accounting/tax-profiles") return json(null);
    return route.fulfill({ status: 404, contentType: "application/json", body: "{}" });
  });
}

test("mobile accounting controls and disclosures meet the 44 px target", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 740 });
  await mockAccountingApi(page);
  await page.goto("/comptabilite");

  await expect(page.getByRole("heading", { name: "Registre annuel" })).toBeVisible();
  await expect(page.locator('.ledger-table[role="region"]')).toHaveCount(1);

  const targets = [
    page.getByRole("link", { name: "Accueil", exact: true }),
    page.getByRole("spinbutton", { name: "Année fiscale" }),
    page.getByRole("button", { name: "Télécharger le CSV" }),
    page.locator("summary").filter({ hasText: "Ajouter une catégorie" }),
  ];
  for (const target of targets) {
    const box = await target.boundingBox();
    expect(box?.height).toBeGreaterThanOrEqual(44);
  }

  const horizontalOverflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(horizontalOverflow).toBe(0);
});

test("invoice table has an accessible name and can be scrolled with the keyboard", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 740 });
  await mockAccountingApi(page);
  await page.goto("/comptabilite");

  const region = page.locator('.ledger-table[role="region"]');
  await expect(region).toHaveAccessibleName(/Factures et paiements de/);
  await expect(region).toHaveAttribute("tabindex", "0");

  const dimensions = await region.evaluate((element) => ({
    clientWidth: element.clientWidth,
    scrollWidth: element.scrollWidth,
  }));
  expect(dimensions.scrollWidth).toBeGreaterThan(dimensions.clientWidth);

  await region.focus();
  await expect(region).toBeFocused();
  await region.press("ArrowRight");
  await expect.poll(() => region.evaluate((element) => element.scrollLeft)).toBeGreaterThan(0);
});

test("mobile action links remain easy to tap and stay within the viewport", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 740 });
  await page.route("**/api/setup/owner", (route) => route.fulfill({
    status: 200,
    contentType: "application/json",
    body: JSON.stringify({ available: false }),
  }));
  await page.goto("/configuration-initiale");

  const link = page.getByRole("link", { name: "Retour à l’accueil" });
  await expect(link).toBeVisible();
  const box = await link.boundingBox();
  expect(box?.height).toBeGreaterThanOrEqual(44);
  expect(await link.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true);
});
