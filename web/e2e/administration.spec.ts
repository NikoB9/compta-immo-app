import { expect, test, type Page } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";

const session = {
  email: "owner@example.invalid",
  workspaces: [{ workspace_id: "workspace-test", workspace_name: "Espace fictif", role: "owner" }],
  projects: [
    { workspace_id: "workspace-test", project_id: "kitchen", project_name: "Cuisine fictive", building_id: "building-test", status: "active" },
    { workspace_id: "workspace-test", project_id: "bath", project_name: "Salle de bain fictive", building_id: "building-test", status: "active" },
  ],
  buildings: [{
    workspace_id: "workspace-test", building_id: "building-test", building_label: "Bien fictif", active: true,
    address_line1: "1 rue de test", postal_code: "00000", locality: "Commune fictive", units: [],
  }],
};
const date = "2026-12-01T10:00:00.000Z";
const guest = { id: "guest", email: "guest@example.invalid", displayName: "Invité fictif", active: true, createdAt: date, lastSeenAt: date, role: null, hasProfile: true, canAdminister: true, projects: [{ id: "kitchen", name: "Cuisine fictive" }] };
const invitation = { id: "invitation", projectId: "bath", projectName: "Salle de bain fictive", email: "new@example.invalid", userId: null, status: "opened", createdAt: date, expiresAt: "2027-01-01T10:00:00.000Z", openedAt: date, acceptedAt: null };
const unconfigured = { enabled: true, mode: "manual", baseUrl: null, model: null, instructions: null, hasOwnKey: false, canStoreKey: true, server: null, available: false, reason: "Aucun agent IA n’est configuré.", effective: null };

async function openAdministration(page: Page, incomplete: unknown[] = []) {
  const sent: unknown[] = [];
  let active = true;
  await page.route("**/api/**", (route) => route.fulfill({ status: 404, json: {} }));
  await page.route("**/api/auth/session", (route) => route.fulfill({ json: session }));
  await page.route("**/api/admin/users?*", (route) => route.fulfill({ json: { accounts: [{ ...guest, active }], invitations: [invitation] } }));
  await page.route("**/api/admin/users/guest*", (route) => {
    if (route.request().method() !== "PATCH") return route.fulfill({ json: { profile: null, history: [] } });
    const body = route.request().postDataJSON() as { active: boolean };
    sent.push(body);
    active = body.active;
    return route.fulfill({ json: {} });
  });
  await page.route("**/api/admin/ai-reading/models", (route) => {
    const body = route.request().postDataJSON() as { apiKey: string | null };
    return body.apiKey === "refused-key"
      ? route.fulfill({ status: 424, json: { error: "L’agent IA refuse la clé." } })
      : route.fulfill({ json: { models: [{ id: "text-test", vision: false }, { id: "vision-test", vision: true }] } });
  });
  await page.route("**/api/admin/incomplete-documents?*", (route) => route.fulfill({ json: incomplete }));
  await page.route("**/api/admin/ai-reading?*", (route) => route.fulfill({ json: unconfigured }));
  await page.route("**/api/admin/ai-reading", (route) => {
    const body = route.request().postDataJSON() as { baseUrl: string; model: string; mode: string };
    sent.push(body);
    return route.fulfill({ json: { ...unconfigured, mode: body.mode, baseUrl: body.baseUrl, model: body.model, hasOwnKey: true, available: true, reason: null, effective: { host: "agent.example.invalid", model: body.model } } });
  });
  await page.goto("/administration");
  return sent;
}

test("administration shows the enrolment step and suspends an account", async ({ page }) => {
  page.on("dialog", (dialog) => dialog.accept());
  const sent = await openAdministration(page);
  await expect(page.getByText("Connectée, invitation à accepter")).toBeVisible();
  await page.getByText("guest@example.invalid").click();
  await page.getByRole("button", { name: "Suspendre le compte" }).click();
  await expect(page.getByRole("button", { name: "Réactiver le compte" })).toBeVisible();
  expect(sent).toEqual([expect.objectContaining({ workspaceId: "workspace-test", active: false })]);
});

test("files that were cut are listed for the owner, and nothing shows without them", async ({ page }) => {
  await openAdministration(page);
  await expect(page.getByText("guest@example.invalid")).toBeVisible();
  await expect(page.getByRole("heading", { name: /probablement incomplètes/ })).toHaveCount(0);

  await page.unrouteAll();
  await page.setViewportSize({ width: 320, height: 740 });
  await openAdministration(page, [{ id: "cut-document", filename: "facture-fictive-tres-longue-numerisee-en-haute-definition.pdf", createdAt: date }]);
  const notice = page.getByRole("region", { name: "Pièces probablement incomplètes, à renvoyer (1)" });
  await expect(notice.getByRole("listitem")).toContainText("ajoutée le 01/12/2026");
  await expect(notice.getByRole("link", { name: /facture-fictive/ })).toHaveAttribute("href", "/api/documents/cut-document");
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
  expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
});

test("the AI agent is configured from the interface and its key is not shown again", async ({ page }) => {
  const sent = await openAdministration(page);
  const agent = page.getByRole("region", { name: "Agent IA de lecture des factures" });
  await expect(agent.getByText("Aucun agent IA n’est configuré.")).toBeVisible();
  await expect(agent.getByRole("button", { name: "Tester avec une facture fictive" })).toBeDisabled();
  await agent.getByLabel("Adresse de l’agent").fill("https://agent.example.invalid");
  await agent.getByLabel("Clé").fill("fictional-key");
  await agent.getByLabel("Modèle").fill("vision-test");
  await agent.getByRole("button", { name: "Enregistrer les réglages" }).click();
  await expect(agent.getByText("vision-test sur agent.example.invalid")).toBeVisible();
  await expect(agent.getByLabel("Clé")).toHaveValue("");
  await expect(agent.getByRole("button", { name: "Tester avec une facture fictive" })).toBeEnabled();
  expect(sent).toEqual([expect.objectContaining({ provider: "workspace", mode: "manual", apiKey: "fictional-key" })]);
});

test("the model is picked from the ones the agent offers", async ({ page }) => {
  const sent = await openAdministration(page);
  const agent = page.getByRole("region", { name: "Agent IA de lecture des factures" });
  await agent.getByLabel("Adresse de l’agent").fill("https://agent.example.invalid");
  await agent.getByLabel("Clé").fill("refused-key");
  await agent.getByRole("button", { name: "Choisir parmi les modèles disponibles" }).click();
  await expect(agent.getByRole("alert")).toHaveText("L’agent IA refuse la clé.");
  await expect(agent.getByRole("textbox", { name: "Modèle" })).toBeVisible();
  await agent.getByLabel("Clé").fill("fictional-key");
  await agent.getByRole("button", { name: "Choisir parmi les modèles disponibles" }).click();
  await expect(agent.getByText("2 modèles disponibles avec cette clé.")).toBeVisible();
  await agent.getByRole("combobox", { name: "Modèle" }).selectOption({ label: "vision-test (lit les images)" });
  await agent.getByRole("button", { name: "Enregistrer les réglages" }).click();
  await expect(agent.getByText("vision-test sur agent.example.invalid")).toBeVisible();
  await expect(agent.getByRole("combobox", { name: "Modèle" })).toHaveValue("vision-test");
  expect(sent).toEqual([expect.objectContaining({ model: "vision-test" })]);
  await agent.getByLabel("Adresse de l’agent").fill("https://other.example.invalid");
  await expect(agent.getByRole("textbox", { name: "Modèle" })).toHaveValue("vision-test");
});

test("a failed agent test explains itself even when a proxy answers with a page", async ({ page }) => {
  await openAdministration(page);
  const agent = page.getByRole("region", { name: "Agent IA de lecture des factures" });
  await agent.getByLabel("Adresse de l’agent").fill("https://agent.example.invalid");
  await agent.getByLabel("Clé").fill("fictional-key");
  await agent.getByLabel("Modèle").fill("vision-test");
  await agent.getByRole("button", { name: "Enregistrer les réglages" }).click();
  await page.route("**/api/ocr/litellm", (route) => route.fulfill({ status: 502, contentType: "text/html", body: "<!DOCTYPE html><title>Bad gateway</title>" }));
  await agent.getByRole("button", { name: "Tester avec une facture fictive" }).click();
  await expect(agent.getByRole("alert")).toContainText("code 502");
});

test("administration stays accessible on a small screen", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 740 });
  await openAdministration(page);
  await page.getByText("guest@example.invalid").click();
  await expect(page.getByRole("button", { name: "Suspendre le compte" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Enregistrer les réglages" })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
  expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
});

test("project creation comes before the choice of the displayed project", async ({ page }) => {
  await page.route("**/api/**", (route) => route.fulfill({ status: 404, json: {} }));
  await page.route("**/api/auth/session", (route) => route.fulfill({ json: session }));
  await page.route("**/api/projects", (route) => route.fulfill({ json: [{ id: "kitchen", name: "Cuisine fictive", status: "active", workspaceId: "workspace-test", buildingId: "building-test" }] }));
  await page.goto("/chantiers");
  const creation = await page.getByRole("heading", { name: "Créer un chantier" }).boundingBox();
  const picker = await page.getByLabel("Chantier affiché").boundingBox();
  expect(creation!.y).toBeLessThan(picker!.y);
});
