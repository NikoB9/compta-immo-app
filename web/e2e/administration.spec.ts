import { expect, test, type Page } from "@playwright/test";
import sharp from "sharp";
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
const guest = { id: "guest", email: "guest@example.invalid", displayName: "Invité fictif", active: true, createdAt: date, lastSeenAt: date, role: null, hasProfile: true, canAdminister: true, awaitsFirstVisit: false, canPrepare: false, projects: [{ id: "kitchen", name: "Cuisine fictive" }] };
const invitation = { id: "invitation", projectId: "bath", projectName: "Salle de bain fictive", email: "new@example.invalid", userId: null, status: "opened", createdAt: date, expiresAt: "2027-01-01T10:00:00.000Z", openedAt: date, acceptedAt: null };
const unconfigured = { enabled: true, mode: "manual", baseUrl: null, model: null, instructions: null, hasOwnKey: false, canStoreKey: true, server: null, available: false, reason: "Aucun agent IA n’est configuré.", effective: null };

async function openAdministration(page: Page, incomplete: unknown[] = [], others: unknown[] = [], invitations: unknown[] = [invitation]) {
  const sent: unknown[] = [];
  let active = true;
  await page.route("**/api/**", (route) => route.fulfill({ status: 404, json: {} }));
  await page.route("**/api/auth/session", (route) => route.fulfill({ json: session }));
  await page.route("**/api/admin/users?*", (route) => route.fulfill({ json: { accounts: [{ ...guest, active }, ...others], invitations } }));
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

test("the profile of a person who never came in is prepared, then left to them once they come in", async ({ page }) => {
  page.on("dialog", (dialog) => dialog.accept());
  await page.setViewportSize({ width: 320, height: 740 });
  // A signature drawn in dark ink, so that the preview shows it.
  const png = await sharp(Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="480" height="160"><path d="M20 120 C80 20 120 150 170 70 S260 20 300 110 S400 60 460 40" fill="none" stroke="#1d3557" stroke-width="6" stroke-linecap="round"/></svg>`)).png().toBuffer();
  // Prepared from a pending invitation: no project, no administration of the account, only the profile.
  const artisan = { ...guest, id: "artisan", email: "artisan@example.invalid", displayName: "artisan", lastSeenAt: null, hasProfile: false,
    canAdminister: false, awaitsFirstVisit: true, canPrepare: true, projects: [] };
  const sent: Array<{ method: string; path: string; body?: unknown }> = [];
  await openAdministration(page, [], [artisan], [{ ...invitation, status: "pending", openedAt: null },
    { ...invitation, id: "opened", email: "came@example.invalid", status: "opened" }]);
  await page.route("**/api/projects/bath/invitations/invitation", (route) => {
    sent.push({ method: route.request().method(), path: new URL(route.request().url()).pathname });
    return route.fulfill({ status: 201, json: { userId: "prepared" } });
  });
  let signature = false;
  await page.route("**/api/admin/users/artisan**", (route) => {
    const request = route.request();
    const { pathname, search } = new URL(request.url());
    if (pathname.endsWith("/signature")) {
      sent.push({ method: request.method(), path: `${pathname}${search.replace(/&?v=[^&]*/, "")}` });
      if (request.method() === "PUT") { signature = true; return route.fulfill({ json: { available: true, updatedAt: "2026-12-20T10:00:00.000Z" } }); }
      return route.fulfill({ status: 200, contentType: "image/png", body: png });
    }
    if (request.method() === "PUT") {
      sent.push({ method: "PUT", path: pathname, body: request.postDataJSON() });
      return route.fulfill({ json: request.postDataJSON() });
    }
    return route.fulfill({ json: { profile: null, signature: { available: signature, updatedAt: null }, history: [] } });
  });

  // A pending invitation gets its account, so that its profile can be prepared.
  await page.getByRole("button", { name: "Préparer le profil de new@example.invalid" }).click();
  await expect(page.getByRole("status")).toContainText("Compte créé pour new@example.invalid");
  await expect(page.getByRole("status")).toContainText("sans accès au chantier avant l’acceptation de l’invitation");
  expect(sent).toEqual([{ method: "POST", path: "/api/projects/bath/invitations/invitation" }]);
  // Someone already let in by Cloudflare Access has come: their profile is theirs to fill.
  await expect(page.getByRole("button", { name: "Préparer le profil de came@example.invalid" })).toHaveCount(0);

  const sheet = page.locator("details.user-sheet").filter({ hasText: "artisan@example.invalid" });
  await expect(sheet.locator("summary").first()).toContainText("Profil à préparer, accès à l’acceptation de l’invitation");
  await sheet.getByText("artisan@example.invalid").click();
  await expect(sheet.getByText("Cette personne n’est pas encore venue")).toBeVisible();
  // The access still comes with the invitation only.
  await expect(sheet.getByText("l’accès sera donné quand cette personne acceptera son invitation")).toBeVisible();
  await expect(sheet.getByRole("button", { name: /Donner l’accès|Suspendre le compte|Nommer administrateur/ })).toHaveCount(0);
  await sheet.getByLabel("Nom affiché").fill("Artisan fictif");
  await sheet.getByLabel("Adresse", { exact: true }).fill("3 rue fictive");
  await sheet.getByLabel("Code postal").fill("00000");
  await sheet.getByLabel("Ville").fill("Commune fictive");
  await sheet.getByLabel("Statut").selectOption("professional");
  await sheet.getByLabel("Raison sociale").fill("Entreprise fictive");
  await sheet.getByLabel("SIRET").fill("12345678901234");
  await sheet.getByRole("button", { name: "Enregistrer ce profil" }).click();
  await expect(page.getByRole("status").first()).toContainText("Profil de Artisan fictif enregistré.");
  expect(sent.at(-1)).toEqual({ method: "PUT", path: "/api/admin/users/artisan/profile", body: expect.objectContaining({
    workspaceId: "workspace-test", displayName: "Artisan fictif", partyStatus: "professional", companyName: "Entreprise fictive", siret: "12345678901234",
  }) });

  const image = sheet.getByRole("region", { name: "Image de signature de artisan" });
  await image.getByLabel("Ajouter une image").setInputFiles({ name: "signature.png", mimeType: "image/png", buffer: png });
  await image.getByRole("button", { name: "Enregistrer l’image" }).click();
  const preview = image.getByRole("img", { name: "Aperçu de l’image de signature de artisan" });
  await expect(preview).toBeVisible();
  await expect.poll(() => preview.evaluate((element: HTMLImageElement) => element.complete && element.naturalWidth)).toBe(480);
  expect(sent).toContainEqual({ method: "PUT", path: "/api/admin/users/artisan/signature?workspaceId=workspace-test" });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
  expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
  await sheet.screenshot({ path: test.info().outputPath("profil-prepare.png") });

  // The guest came in: their profile is shown without a way to change it, and their signature is not shown.
  const visited = page.locator("details.user-sheet").filter({ hasText: "guest@example.invalid" });
  await visited.getByText("guest@example.invalid").click();
  await expect(visited.getByText("Cette personne est déjà venue")).toBeVisible();
  await expect(visited.getByLabel("Nom affiché")).toBeDisabled();
  await expect(visited.getByRole("button", { name: "Enregistrer ce profil" })).toHaveCount(0);
  await expect(visited.getByRole("region", { name: /Image de signature/ })).toHaveCount(0);
});
