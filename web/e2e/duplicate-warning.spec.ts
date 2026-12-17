import { expect, test } from "@playwright/test";

test("adding an invoice twice warns, names the first one and asks before adding it", async ({ page }) => {
  const keys: string[] = [];
  const confirmations: boolean[] = [];
  await page.route("**/api/**", (route) => {
    const { pathname } = new URL(route.request().url());
    if (pathname === "/api/auth/session") return route.fulfill({ json: {
      workspaces: [{ workspace_id: "workspace-test", workspace_name: "Espace fictif" }], projects: [],
      buildings: [{ workspace_id: "workspace-test", building_id: "one", building_label: "Bien un", active: true, address_line1: "1 rue de test", postal_code: "00000", locality: "Commune fictive", units: [] }],
    } });
    if (pathname === "/api/accounting/invoices" && route.request().method() === "POST") {
      const body = route.request().postDataBuffer()!.toString("utf8");
      keys.push(body.match(/name="idempotencyKey"\r\n\r\n(\S+)/)![1]);
      const confirmed = /name="confirmDuplicate"\r\n\r\ntrue/.test(body);
      confirmations.push(confirmed);
      return confirmed ? route.fulfill({ status: 201, json: { id: "second" } }) : route.fulfill({ status: 409, json: {
        error: "Cette facture semble déjà enregistrée.",
        duplicate: { kind: "invoice", reason: "reference", id: "first", year: 2025, supplierName: "Fournisseur fictif", invoiceNumber: "F-1", invoiceDate: "2025-12-30", totalCents: 12_345 },
      } });
    }
    if (pathname === "/api/accounting/tax-profiles") return route.fulfill({ json: null });
    return route.fulfill({ json: pathname.includes("/ocr") ? {} : [] });
  });

  await page.goto("/comptabilite?onglet=factures&annee=2026");
  await page.getByRole("button", { name: "Ajouter une facture" }).click();
  const form = page.getByRole("form", { name: "Nouvelle facture" });
  await form.getByLabel("Facture PDF ou image").setInputFiles({ name: "facture.png", mimeType: "image/png", buffer: Buffer.from("iVBORw0KGgo=", "base64") });
  await expect(form.getByRole("button", { name: "Enregistrer la facture" })).toBeEnabled({ timeout: 60_000 });
  await form.getByLabel("Fournisseur").fill("Fournisseur fictif");
  await form.getByLabel("Numéro de facture").fill("F-1");
  await form.getByLabel("Total TTC (€)").fill("123,45");
  await form.getByRole("button", { name: "Enregistrer la facture" }).click();

  const warning = form.getByRole("alert");
  await expect(warning).toBeFocused();
  await expect(warning).toContainText(/Fournisseur fictif · F-1 · 30\/12\/2025 · 123,45\s€/);
  await expect(warning.getByRole("link", { name: "Voir la facture déjà enregistrée" }))
    .toHaveAttribute("href", "/comptabilite?onglet=factures&annee=2025&espace=workspace-test&ligne=first");
  await warning.getByRole("button", { name: "Ajouter quand même" }).click();

  await expect(page.getByText(/^Facture enregistrée/)).toBeVisible();
  await expect(form).toHaveCount(0);
  expect(confirmations).toEqual([false, true]);
  expect(keys[1]).toBe(keys[0]);
});
