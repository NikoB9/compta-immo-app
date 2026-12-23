import { expect, test, type Page } from "@playwright/test";
import { readFile } from "node:fs/promises";
import AxeBuilder from "@axe-core/playwright";

const session = {
  workspaces: [{ workspace_id: "workspace-test", workspace_name: "Espace fictif" }], projects: [],
  buildings: [{ workspace_id: "workspace-test", building_id: "one", building_label: "Bien un", active: true, address_line1: "1 rue de test", postal_code: "00000", locality: "Commune fictive", units: [] }],
};
const categories = [
  { code: "2044-222", label: "Dépense non déductible fictive", entryType: "expense" },
  { code: "2044-224", label: "Travaux fictifs", entryType: "expense" },
];
const receipt = {
  id: "invoice-payment-brico", buildingRef: "one", unitRef: null, occurredOn: "2026-03-02", taxYear: 2026, entryType: "expense",
  description: "Paiement facture Brico fictif n° 045017", amountCents: 6_502, administrativeAmountCents: 6_502, internalOnlyCents: 0, categoryCode: null, currency: "EUR",
  reviewStatus: "needs_review", documents: [], allocations: [] as Array<{ categoryCode: string; categoryLabel: string; amountCents: number }>,
  linkedInvoicePayment: true, paidBy: "owner",
};
const splitReceipt = { ...receipt, allocations: [
  { categoryCode: "2044-222", categoryLabel: "Dépense non déductible fictive", amountCents: 6_293 },
  { categoryCode: "2044-224", categoryLabel: "Travaux fictifs", amountCents: 209 },
] };
const invoice = {
  id: "invoice-brico", supplierName: "Brico fictif", invoiceNumber: "045017", invoiceDate: "2026-03-02", totalCents: 6_502, paidCents: 0, payments: [],
  buildingId: "one", unitRef: null, documentId: "document-brico", filename: "ticket-brico-fictif.pdf", reviewStatus: "needs_review", projectId: null, ocrText: null, ocrLines: [],
};

async function open(page: Page, tab: "ecritures" | "factures" | "reglages", split = false) {
  const sent: Array<{ method: string; path: string; body: Record<string, unknown> }> = [];
  const entry = structuredClone(split ? splitReceipt : receipt);
  await page.route("**/api/**", (route) => {
    const request = route.request();
    const { pathname, searchParams } = new URL(request.url());
    if (pathname === "/api/auth/session") return route.fulfill({ json: session });
    if (pathname === "/api/accounting/categories") return route.fulfill({ json: categories });
    if (pathname === "/api/accounting/entries") return route.fulfill({ json: searchParams.get("archived") ? [] : [entry] });
    if (pathname === "/api/accounting/invoices" && request.method() === "GET") return route.fulfill({ json: [invoice] });
    if (pathname === "/api/accounting/tax-profiles") return route.fulfill({ json: null });
    if (request.method() !== "GET") {
      const body = request.postDataJSON();
      sent.push({ method: request.method(), path: pathname, body });
      if (pathname.endsWith("/allocations")) entry.allocations = body.allocations.map((part: { categoryCode: string; amountCents: number }) => ({
        ...part, categoryLabel: categories.find((category) => category.code === part.categoryCode)!.label,
      }));
      return route.fulfill({ status: request.method() === "POST" ? 201 : 200, json: { id: "payment" } });
    }
    return route.fulfill({ json: [] });
  });
  await page.goto(`/comptabilite?onglet=${tab}&annee=2026`);
  return sent;
}

test("a receipt paid at once is split between two rubrics after the fact, to the cent", async ({ page }) => {
  const sent = await open(page, "ecritures");
  await page.getByRole("button", { name: `Plus d’actions : ${receipt.description}` }).click();
  await page.getByRole("button", { name: "Répartir sur plusieurs rubriques" }).click();
  const form = page.getByRole("form", { name: `Répartir : ${receipt.description}` });
  await expect(form.getByText(/Les parts font bien 65,02\s€\./)).toBeVisible();
  await form.getByLabel("Rubrique 1").selectOption("2044-222");
  await form.getByLabel("Montant 1 (€)").fill("62,93");
  await expect(form.getByText(/Reste à répartir : 2,09\s€ sur 65,02\s€\./)).toBeVisible();
  await form.getByLabel("Rubrique 2").selectOption("2044-224");
  await form.getByLabel("Montant 2 (€)").fill("2,10");
  await expect(form.getByText(/Les parts dépassent le total de 0,01\s€\./)).toBeVisible();
  await form.getByRole("button", { name: "Enregistrer la répartition" }).click();
  await expect(page.locator(".ledger-error")).toHaveText(/Les parts dépassent le montant de 0,01\s€\./);
  expect(sent).toEqual([]);

  await form.getByLabel("Montant 2 (€)").fill("2,09");
  await form.getByRole("button", { name: "Enregistrer la répartition" }).click();
  await expect(page.getByText("Répartition enregistrée. L’écriture est à vérifier.")).toBeVisible();
  expect(sent).toEqual([{ method: "PUT", path: `/api/accounting/entries/${receipt.id}/allocations`, body: {
    workspaceId: "workspace-test", allocations: [{ categoryCode: "2044-222", amountCents: 6_293 }, { categoryCode: "2044-224", amountCents: 209 }],
  } }]);

  const row = page.getByRole("row", { name: new RegExp(receipt.description) }).first();
  await expect(row).toContainText("Répartie");
  await expect(row).toContainText(/Dépense non déductible fictive : 62,93\s€/);
  await expect(row.getByRole("button", { name: `Confirmer : ${receipt.description}` })).toBeVisible();
  await page.getByText("Détail par catégorie").click();
  const byCategory = page.getByRole("table", { name: "Par catégorie" });
  await expect(byCategory.getByRole("row", { name: /Dépense non déductible fictive/ })).toContainText(/62,93\s€/);
  await expect(byCategory.getByRole("row", { name: /Travaux fictifs/ })).toContainText(/2,09\s€/);
  await expect(page.locator(".totals")).toContainText(/65,02\s€/);
});

test("a payment can be split when it is recorded", async ({ page }) => {
  const sent = await open(page, "factures");
  await page.getByRole("button", { name: /^Payer/ }).click();
  const form = page.getByRole("form", { name: "Paiement de la facture Brico fictif" });
  await form.getByLabel("Payé par").selectOption("owner");
  await form.getByLabel("Répartir sur plusieurs rubriques").check();
  await expect(form.getByLabel("Catégorie à classer")).toHaveCount(0);
  await form.getByLabel("Rubrique 1").selectOption("2044-222");
  await form.getByLabel("Montant 1 (€)").fill("62,93");
  await form.getByLabel("Rubrique 2").selectOption("2044-224");
  await form.getByLabel("Montant 2 (€)").fill("2,09");
  await form.getByRole("button", { name: "Enregistrer le paiement" }).click();
  await expect(page.getByText(/Paiement enregistré/)).toBeVisible();
  expect(sent).toEqual([{ method: "POST", path: `/api/accounting/invoices/${invoice.id}/payments`, body: expect.objectContaining({
    amountCents: 6_502, paidBy: "owner", categoryCode: null,
    allocations: [{ categoryCode: "2044-222", amountCents: 6_293 }, { categoryCode: "2044-224", amountCents: 209 }],
  }) }]);
});

test("the split editor stays usable and accessible on a phone", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 740 });
  await open(page, "ecritures");
  await page.getByRole("button", { name: `Plus d’actions : ${receipt.description}` }).click();
  await page.getByRole("button", { name: "Répartir sur plusieurs rubriques" }).click();
  const form = page.getByRole("form", { name: `Répartir : ${receipt.description}` });
  await form.getByLabel("Rubrique 1").selectOption("2044-222");
  await form.getByLabel("Montant 1 (€)").fill("62,93");
  await form.getByLabel("Rubrique 2").selectOption("2044-224");
  await form.getByLabel("Montant 2 (€)").fill("2,09");
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
  const tooSmall = await form.locator("button, select, input").evaluateAll((elements) => elements
    .filter((element) => element.checkVisibility() && element.getBoundingClientRect().height < 44).map((element) => element.outerHTML.slice(0, 120)));
  expect(tooSmall).toEqual([]);
  expect((await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"]).analyze()).violations).toEqual([]);
  await form.screenshot({ path: test.info().outputPath("repartition.png") });
});

test("the re-importable backup keeps a split entry on one row, so importing it again collides with the entry", async ({ page }) => {
  await open(page, "reglages", true);
  const download = page.waitForEvent("download");
  await page.getByRole("button", { name: "Sauvegarde réimportable" }).click();
  const csv = await readFile((await (await download).path())!, "utf8");
  const lines = csv.trim().split("\r\n");
  expect(lines).toHaveLength(2);
  expect(lines[0]).toMatch(/;review_status;allocations$/);
  expect(lines[1]).toMatch(new RegExp(`^ledger-v3;${receipt.id};.*;;6502;6502;0;EUR;.*;2044-222:6293\\|2044-224:209$`));

  await page.getByLabel("Fichier CSV à importer").setInputFiles({ name: "sauvegarde.csv", mimeType: "text/csv", buffer: Buffer.from(csv, "utf8") });
  await expect(page.getByText("1 ligne(s) valide(s), 0 erreur(s).")).toBeVisible();
  await expect(page.getByRole("table", { name: "Aperçu de l’import" })).toContainText(/Répartie.*Dépense non déductible fictive : 62,93\s€/);
  await expect(page.getByText("1 écriture(s) du fichier existent déjà dans le registre. Retirez-les du fichier avant de l’importer.")).toBeVisible();
  await expect(page.getByRole("button", { name: "Confirmer l’import" })).toBeDisabled();
});
