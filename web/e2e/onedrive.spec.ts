import { expect, test, type Page } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";

const session = (role: "owner" | "administrator") => ({
  email: "owner@example.invalid",
  workspaces: [{ workspace_id: "workspace-test", workspace_name: "Espace fictif", role }], projects: [], buildings: [],
});
const CLIENT_ID = "11111111-2222-4333-8444-555555555555";
const date = "2026-12-01T10:00:00.000Z";
const empty = { canConnect: true, connected: false, clientId: null, authority: null, accountLabel: null, mode: "manual", signIn: null, copiedFiles: 0, run: null };
const waiting = { ...empty, signIn: { userCode: "FAUX-1234", url: "https://www.microsoft.com/link", interval: 0, expiresAt: "2099-01-01T10:15:00.000Z", accepted: false } };
const connected = { ...empty, connected: true, clientId: CLIENT_ID, authority: "consumers", accountLabel: "Compte fictif" };
const copying = { state: "running", startedAt: date, finishedAt: null, outcome: null, message: null, planned: 3, sent: 1, failed: 0 };
const partial = { ...copying, state: "finished", finishedAt: date, outcome: "partial", sent: 2, failed: 1, message: "2026/Bien fictif/Facture.pdf : Le fichier est abîmé sur le serveur." };

/** Answers each kind of request with the next description of its list, then keeps giving the last one. */
async function open(page: Page, answers: Record<string, unknown[]>, role: "owner" | "administrator" = "owner") {
  const sent: Array<[string, unknown]> = [];
  await page.route("**/api/**", (route) => route.fulfill({ status: 404, json: {} }));
  await page.route("**/api/auth/session", (route) => route.fulfill({ json: session(role) }));
  await page.route("**/api/admin/users?*", (route) => route.fulfill({ json: { accounts: [], invitations: [] } }));
  await page.route(/\/api\/admin\/onedrive/, (route) => {
    const request = route.request();
    const key = `${request.method()} ${new URL(request.url()).pathname.replace("/api/admin/onedrive", "") || "/"}`;
    if (request.method() !== "GET") sent.push([key, request.postDataJSON()]);
    const list = answers[key];
    if (!list) return route.fulfill({ status: 500, json: { error: `unexpected ${key}` } });
    return route.fulfill({ json: list.length > 1 ? list.shift() : list[0] });
  });
  await page.goto("/administration");
  return { sent, panel: page.getByRole("region", { name: "Copie vers OneDrive" }) };
}

test("the owner connects with a code and follows a copy", async ({ page }) => {
  page.on("dialog", (dialog) => dialog.accept());
  // The development server mounts the page twice, so the first answer lasts until a copy starts.
  const reads: unknown[] = [empty];
  const { sent, panel } = await open(page, {
    "GET /": reads,
    "POST /sign-in": [waiting], "PUT /sign-in": [waiting, connected],
    "POST /copies": [{ ...connected, run: copying }],
    "PUT /": [{ ...connected, copiedFiles: 2, run: partial, mode: "daily" }],
    "DELETE /": [{ ...empty, clientId: CLIENT_ID, authority: "consumers", copiedFiles: 2 }],
  });
  await panel.getByLabel("ID d’application (client)").fill(CLIENT_ID);
  await panel.getByRole("button", { name: "Connecter" }).click();
  await expect(panel.getByText("FAUX-1234")).toBeVisible();
  await expect(panel.getByRole("link", { name: "Ouvrir microsoft.com/link" })).toHaveAttribute("href", "https://www.microsoft.com/link");
  await expect(panel.getByText("OneDrive est connecté.")).toBeVisible();
  await expect(panel.getByText("Rien ne part sans votre clic.")).toBeVisible();

  reads[0] = { ...connected, copiedFiles: 2, run: partial };
  await panel.getByRole("button", { name: "Copier maintenant" }).click();
  await expect(panel.getByText("1 fichier envoyé sur 3. Vous pouvez fermer cette page.")).toBeVisible();
  await expect(panel.getByRole("button", { name: "Copie en cours…" })).toBeDisabled();
  await expect(panel.getByText("2 fichiers envoyés, 1 non copié.")).toBeVisible();
  await expect(panel.getByText("Le fichier est abîmé sur le serveur.")).toBeVisible();

  await panel.getByLabel("Quand copier").selectOption("daily");
  await expect(panel.getByText("Le serveur lance une copie 24 heures après le début de la précédente")).toBeVisible();
  await panel.getByRole("button", { name: "Déconnecter" }).click();
  await expect(panel.getByText("OneDrive est déconnecté. Les fichiers copiés y restent.")).toBeVisible();
  await expect(panel.getByLabel("ID d’application (client)")).toHaveValue(CLIENT_ID);

  expect(sent.filter(([key]) => key !== "PUT /sign-in")).toEqual([
    ["POST /sign-in", { workspaceId: "workspace-test", clientId: CLIENT_ID, authority: "consumers" }],
    ["POST /copies", { workspaceId: "workspace-test", checkMissing: false }],
    ["PUT /", { workspaceId: "workspace-test", mode: "daily" }],
    ["DELETE /", { workspaceId: "workspace-test" }],
  ]);
});

test("a withdrawn access asks for a new connection and keeps the screen accessible on a phone", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 740 });
  const { panel } = await open(page, { "GET /": [{ ...empty, clientId: CLIENT_ID, authority: "consumers", run: { ...partial, outcome: "reconnect", sent: 0, failed: 0, message: "Microsoft n’accepte plus la connexion. L’accès a été retiré ou il a expiré. Reconnectez OneDrive." } }] });
  await expect(panel.getByText("À reconnecter")).toBeVisible();
  await expect(panel.getByRole("button", { name: "Connecter" })).toBeVisible();
  await panel.getByText("Préparer la connexion chez Microsoft").click();
  await expect(panel.getByText("compte Azure gratuit")).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
  expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
});

test("an administrator does not see the OneDrive settings", async ({ page }) => {
  const { panel } = await open(page, {}, "administrator");
  await expect(page.getByRole("heading", { name: "Inviter une personne" })).toBeVisible();
  await expect(panel).toHaveCount(0);
});
