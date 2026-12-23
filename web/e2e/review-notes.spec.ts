import { expect, test, type Page } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";

const session = {
  workspaces: [{ workspace_id: "workspace-test", workspace_name: "Espace fictif" }], projects: [],
  buildings: [{ workspace_id: "workspace-test", building_id: "one", building_label: "Bien un", active: true, address_line1: "1 rue de test", postal_code: "00000", locality: "Commune fictive", units: [] }],
};
const entry = {
  id: "ecart-declare-2024-fictif", buildingRef: "one", unitRef: null, occurredOn: "2024-05-02", taxYear: 2024, entryType: "expense",
  description: "Écart déclaré, revêtement de sol fictif", amountCents: 15_980, administrativeAmountCents: 15_980, internalOnlyCents: 0, categoryCode: null,
  reviewStatus: "confirmed", documents: [{ id: "document-sol", originalFilename: "facture-sol-fictive.pdf" }],
};
const existing = {
  id: "note-1", taxYear: 2024, kind: "omission", body: "Ticket de caisse fictif retrouvé après la déclaration.", amountCents: 1_250, status: "open",
  entry: null, document: null, createdBy: "Propriétaire fictif" as string | null, createdAt: "2026-12-01T10:00:00.000Z", updatedBy: "Propriétaire fictif" as string | null, updatedAt: "2026-12-01T10:00:00.000Z",
};

async function open(page: Page, note: Partial<typeof existing> = {}) {
  const sent: Array<{ method: string; path: string; body: Record<string, unknown> }> = [];
  const notes = [{ ...structuredClone(existing), ...note }];
  await page.route("**/api/**", (route) => {
    const request = route.request();
    const { pathname, searchParams } = new URL(request.url());
    if (pathname === "/api/auth/session") return route.fulfill({ json: session });
    if (pathname === "/api/accounting/entries") return route.fulfill({ json: searchParams.get("year") === "2024" && !searchParams.get("archived") ? [entry] : [] });
    if (pathname.startsWith("/api/accounting/review-notes")) {
      if (request.method() === "GET") return route.fulfill({ json: searchParams.get("year") === "2024" ? notes : [] });
      const body = request.postDataJSON();
      sent.push({ method: request.method(), path: pathname, body });
      const linked = { entry: body.entryRef ? { ref: entry.id, taxYear: 2024, description: entry.description } : null,
        document: body.documentId ? entry.documents[0] : null };
      if (request.method() === "POST") notes.unshift({ ...existing, ...body, ...linked, id: "note-2", createdAt: "2026-12-20T10:00:00.000Z", updatedAt: "2026-12-20T10:00:00.000Z" });
      else Object.assign(notes.find((note) => pathname.endsWith(note.id))!, body, linked, { updatedAt: "2026-12-21T10:00:00.000Z", updatedBy: "Administrateur fictif" });
      return route.fulfill({ status: request.method() === "POST" ? 201 : 200, json: { id: "note-2" } });
    }
    if (pathname === "/api/accounting/tax-profiles") return route.fulfill({ json: null });
    return route.fulfill({ json: [] });
  });
  await page.goto("/comptabilite?onglet=revue&annee=2024");
  return sent;
}

test("a declared year keeps a journal of what was found later, without touching its entries", async ({ page }) => {
  const sent = await open(page);
  await expect(page.getByRole("tab", { name: "Revue (1)" })).toHaveAttribute("aria-selected", "true");
  const panel = page.locator("#panel-revue");
  await expect(panel.getByRole("heading", { name: "Revue compta de 2024" })).toBeVisible();
  await expect(panel.getByText("1 note à traiter sur 1.")).toBeVisible();

  await panel.getByRole("button", { name: "Ajouter une note" }).click();
  const form = panel.getByRole("form", { name: "Nouvelle note de revue" });
  await form.getByLabel("Type").selectOption("input_error");
  await form.getByLabel("Constat").fill("Saisi 159,80 € au lieu de 158,90 € sur la facture de sol.");
  await form.getByLabel("Montant concerné (€, facultatif)").fill("0,90");
  await form.getByLabel("Écriture liée (facultatif)").selectOption(entry.id);
  await form.getByLabel("Pièce liée (facultatif)").selectOption("document-sol");
  await form.getByRole("button", { name: "Ajouter la note" }).click();
  await expect(page.getByText("Note ajoutée à la revue.")).toBeVisible();
  await expect(page.getByRole("tab", { name: "Revue (2)" })).toBeVisible();
  await expect(panel.getByRole("link", { name: entry.description })).toHaveAttribute("href", /onglet=ecritures&annee=2024&espace=workspace-test&ligne=ecart-declare-2024-fictif/);
  await expect(panel.getByRole("link", { name: "facture-sol-fictive.pdf" })).toBeVisible();

  await panel.getByRole("button", { name: /^Modifier la note : Ticket de caisse/ }).click();
  await panel.getByRole("form", { name: "Modifier la note" }).getByLabel("Suite donnée").selectOption("carried_forward");
  await panel.getByRole("button", { name: "Enregistrer la note" }).click();
  await expect(page.getByText("Note modifiée.")).toBeVisible();
  await expect(page.getByRole("tab", { name: "Revue (1)" })).toBeVisible();
  await expect(panel.getByText("Reporté sur une déclaration ultérieure")).toBeVisible();
  await expect(panel.getByText(/modifiée par Administrateur fictif le 21\/12\/2026/)).toBeVisible();

  expect(sent).toEqual([
    { method: "POST", path: "/api/accounting/review-notes", body: {
      workspaceId: "workspace-test", taxYear: 2024, kind: "input_error", status: "open", body: "Saisi 159,80 € au lieu de 158,90 € sur la facture de sol.",
      amountCents: 90, entryRef: entry.id, documentId: "document-sol",
    } },
    { method: "PATCH", path: "/api/accounting/review-notes/note-1", body: {
      workspaceId: "workspace-test", kind: "omission", status: "carried_forward", body: existing.body, amountCents: 1_250, entryRef: null, documentId: null,
    } },
  ]);
});

test("the review journal stays readable and accessible on a phone", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 740 });
  await open(page);
  const panel = page.locator("#panel-revue");
  await panel.getByRole("button", { name: "Ajouter une note" }).click();
  await expect(panel.getByLabel("Constat")).toBeFocused();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
  expect((await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"]).analyze()).violations).toEqual([]);
  await panel.screenshot({ path: test.info().outputPath("revue-compta.png") });
});

test("a note stays in the journal once its author has left the workspace", async ({ page }) => {
  await open(page, { createdBy: null, updatedBy: null, updatedAt: "2026-12-02T10:00:00.000Z" });
  const panel = page.locator("#panel-revue");
  await expect(panel.getByText(existing.body)).toBeVisible();
  await expect(panel.getByText("Notée par une personne retirée de l’espace le 01/12/2026, modifiée par une personne retirée de l’espace le 02/12/2026.")).toBeVisible();
});
