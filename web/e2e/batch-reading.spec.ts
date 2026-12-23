import { expect, test, type Page } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";

const session = { email: "owner@example.invalid", workspaces: [{ workspace_id: "workspace-test", workspace_name: "Espace fictif", role: "owner" }], projects: [], buildings: [] };
const ready = {
  enabled: true, mode: "manual", baseUrl: null, model: null, instructions: null, hasOwnKey: false, canStoreKey: true,
  server: { host: "agent.example.invalid", model: "vision-test" }, available: true, reason: null, effective: { host: "agent.example.invalid", model: "vision-test" },
};
const invoice = (n: number) => ({ id: `invoice-${n}`, documentId: `document-${n}`, supplierName: `Fournisseur fictif ${n}`, invoiceNumber: `F-${n}`, invoiceDate: "2025-0" + n + "-10", totalCents: 1_000 * n });
const invoices = [invoice(1), invoice(2), invoice(3)];
// A 1 × 1 PNG: the agent is fictitious, the browser only has to send an image.
const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64");
const reading = {
  engine: "litellm", engineVersion: "vision-test", recognizedText: "Peinture fictive 10,00 €", pages: [{ page: 1, text: "Peinture fictive 10,00 €", confidence: null, source: "litellm" }],
  lines: [{ description: "Peinture fictive", lineTotalCents: 1_000, sourcePage: 1, confidence: null, source: "litellm", quantity: null, unit: null, unitPriceCents: null, amountBasis: "unknown", taxRateBasisPoints: null, taxAmountCents: null }],
  supplierName: "", invoiceNumber: "", invoiceDate: "", totalCents: null,
};

/** @param refusals how many times the storage of each invoice is refused before it is accepted */
async function open(page: Page, refusals: Record<string, number> = {}) {
  const calls = { agent: 0, stored: [] as Array<Record<string, unknown> & { invoiceId: string }> };
  let gate: Promise<void> = Promise.resolve();
  await page.route("**/api/**", (route) => route.fulfill({ status: 404, json: {} }));
  await page.route("**/api/auth/session", (route) => route.fulfill({ json: session }));
  await page.route("**/api/admin/users?*", (route) => route.fulfill({ json: { accounts: [], invitations: [] } }));
  await page.route("**/api/admin/incomplete-documents?*", (route) => route.fulfill({ json: [] }));
  await page.route(/\/api\/admin\/ai-reading\?/, (route) => route.fulfill({ json: ready }));
  await page.route(/\/api\/admin\/ai-reading\/invoices\?/, (route) => {
    const all = new URL(route.request().url()).searchParams.get("scope") === "all";
    return route.fulfill({ json: { invoices: all ? [...invoices, invoice(4)] : invoices, reviewedCount: 2 } });
  });
  await page.route(/\/api\/documents\/document-\d$/, (route) => route.fulfill({ contentType: "image/png", body: png }));
  // A reading held while the page reloads answers a request that is gone.
  await page.route("**/api/ocr/litellm", async (route) => { calls.agent += 1; await gate; return route.fulfill({ json: reading }).catch(() => undefined); });
  await page.route(/\/api\/accounting\/invoices\/invoice-\d\/ocr$/, (route) => {
    const invoiceId = new URL(route.request().url()).pathname.split("/")[4];
    calls.stored.push({ invoiceId, ...route.request().postDataJSON() });
    if ((refusals[invoiceId] ?? 0) > 0) {
      refusals[invoiceId] -= 1;
      return route.fulfill({ status: 409, json: { error: "Des lignes de cette facture ont été vérifiées ou corrigées. Elles sont gardées et la facture n’est pas relue." } });
    }
    return route.fulfill({ status: 201, json: { lineCount: 1 } });
  });
  await page.goto("/administration");
  return { calls, hold: () => { let release = () => {}; gate = new Promise((resolve) => { release = resolve; }); return () => release(); } };
}

test("invoices without lines are read again one at a time, paused, resumed after a reload and retried", async ({ page }) => {
  const dialogs: string[] = [];
  page.on("dialog", (dialog) => { dialogs.push(dialog.message()); void dialog.accept(); });
  const { calls, hold } = await open(page, { "invoice-3": 1 });
  const batch = page.getByRole("region", { name: "Relire les factures avec l’agent IA" });
  await expect(batch.getByText("3 factures seront envoyées")).toBeVisible();
  await expect(batch).toContainText("(vision-test sur agent.example.invalid). Le fournisseur facture chaque lecture.");
  await expect(batch).toContainText("2 factures dont des lignes ont été vérifiées sont laissées de côté.");
  await batch.getByLabel(/Toutes, y compris/).check();
  await expect(batch.getByText("4 factures seront envoyées")).toBeVisible();
  await batch.getByLabel(/Seulement celles qui n’ont aucune ligne/).check();
  await expect(batch.getByText("3 factures seront envoyées")).toBeVisible();
  expect(calls.agent).toBe(0);

  // The second reading waits, the pause is asked meanwhile: it ends with that invoice.
  let release = () => {};
  page.on("request", (request) => { if (request.url().endsWith("/api/documents/document-2")) release = hold(); });
  await batch.getByRole("button", { name: "Lancer la relecture" }).click();
  expect(dialogs).toEqual(["Envoyer 3 factures à l’agent IA (vision-test sur agent.example.invalid) ? Chaque facture est une lecture que ce fournisseur facture."]);
  await expect(batch.getByText(/Lecture en cours : Fournisseur fictif 2 n° F-2\./)).toBeVisible();
  await batch.getByRole("button", { name: "Mettre en pause" }).click();
  release();
  await expect(batch.getByRole("status")).toHaveText("Relecture en pause. Elle reprend là où elle s’est arrêtée. 2 factures relues sur 3.");

  await page.reload();
  await expect(batch.getByRole("status")).toHaveText("Relecture en pause. Elle reprend là où elle s’est arrêtée. 2 factures relues sur 3.");
  expect(calls.agent).toBe(2);
  await batch.getByRole("button", { name: "Reprendre la relecture" }).click();
  await expect(batch.getByRole("status")).toHaveText("Relecture terminée. 2 factures relues sur 3, 1 erreur.");
  await expect(batch.getByRole("listitem")).toContainText(["Fournisseur fictif 3 n° F-3Des lignes de cette facture ont été vérifiées ou corrigées."]);
  await batch.getByRole("button", { name: "Réessayer les erreurs" }).click();
  await expect(batch.getByRole("status")).toHaveText("Relecture terminée. 3 factures relues sur 3.");
  await batch.getByRole("button", { name: "Fermer le bilan" }).click();
  await expect(batch.getByText("3 factures seront envoyées")).toBeVisible();

  expect(calls.agent).toBe(4);
  expect(calls.stored.map(({ invoiceId, keepReviewedLines, workspaceId, engine }) => ({ invoiceId, keepReviewedLines, workspaceId, engine }))).toEqual(
    ["invoice-1", "invoice-2", "invoice-3", "invoice-3"].map((invoiceId) => ({ invoiceId, keepReviewedLines: true, workspaceId: "workspace-test", engine: "litellm" })));
  expect(calls.stored[0]).toMatchObject({ reviewedFields: { supplierName: "Fournisseur fictif 1", invoiceNumber: "F-1", invoiceDate: "2025-01-10", totalCents: 1_000 }, lines: reading.lines });
});

test("the batch reading stays accessible on a phone", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 740 });
  await open(page);
  const batch = page.getByRole("region", { name: "Relire les factures avec l’agent IA" });
  await expect(batch.getByText("3 factures seront envoyées")).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
  expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
  await batch.screenshot({ path: test.info().outputPath("relecture-ia.png") });
});

/** Holds the agent's answer for the invoice whose document is asked next. */
function holdOn(page: Page, hold: () => () => void, documentId: string) {
  let release = () => {};
  const watch = (request: { url: () => string }) => { if (request.url().endsWith(`/api/documents/${documentId}`)) { release = hold(); page.off("request", watch); } };
  page.on("request", watch);
  return () => release();
}

test("leaving the page stops the reading, and an invoice cut off by a reload is not sent again without asking", async ({ page }) => {
  const dialogs: string[] = [];
  let answer = true;
  page.on("dialog", (dialog) => { dialogs.push(dialog.message()); void (answer ? dialog.accept() : dialog.dismiss()); });
  const { calls, hold } = await open(page);
  const batch = page.getByRole("region", { name: "Relire les factures avec l’agent IA" });
  const release = holdOn(page, hold, "document-2");
  await batch.getByRole("button", { name: "Lancer la relecture" }).click();
  await expect(batch.getByText(/Lecture en cours : Fournisseur fictif 2 n° F-2\./)).toBeVisible();

  // Another page of the app: the invoice being read is stored, the next one is not sent.
  await page.getByRole("navigation", { name: "Navigation principale" }).getByRole("link", { name: "Profil" }).click();
  await expect(page).toHaveURL(/\/profil$/);
  release();
  await expect.poll(() => calls.stored.length).toBe(2);
  await page.getByRole("navigation", { name: "Navigation principale" }).getByRole("link", { name: "Administration" }).click();
  await expect(batch.getByRole("status")).toHaveText("Relecture en pause. Elle reprend là où elle s’est arrêtée. 2 factures relues sur 3.");
  expect(calls.agent).toBe(2);

  // A reload while the third invoice is with the agent: on resuming, it is asked about, and left aside.
  holdOn(page, hold, "document-3");
  await batch.getByRole("button", { name: "Reprendre la relecture" }).click();
  await expect(batch.getByText(/Lecture en cours : Fournisseur fictif 3 n° F-3\./)).toBeVisible();
  await expect.poll(() => calls.agent).toBe(3);
  await page.reload();
  await expect(batch.getByText("La lecture de Fournisseur fictif 3 n° F-3 a été interrompue. Elle vous sera demandée avant d’être renvoyée.")).toBeVisible();
  answer = false;
  await batch.getByRole("button", { name: "Reprendre la relecture" }).click();
  await expect(batch.getByRole("status")).toHaveText("Relecture terminée. 2 factures relues sur 3, 1 erreur.");
  await expect(batch.getByRole("listitem")).toContainText(["Fournisseur fictif 3 n° F-3Lecture interrompue quand la page a été quittée. Elle n’a pas été renvoyée."]);
  expect(dialogs.at(-1)).toBe("La lecture de Fournisseur fictif 3 n° F-3 était en cours quand la page a été quittée : l’agent IA l’a peut-être déjà lue et facturée. La renvoyer ? Sinon, elle reste parmi les erreurs.");
  expect(calls.agent).toBe(3);
  expect(calls.stored.map(({ invoiceId }) => invoiceId)).toEqual(["invoice-1", "invoice-2"]);
});

test("a single reading runs per workspace, whatever the number of tabs", async ({ page, context }) => {
  page.on("dialog", (dialog) => void dialog.accept());
  const first = await open(page);
  const release = holdOn(page, first.hold, "document-2");
  await page.getByRole("region", { name: "Relire les factures avec l’agent IA" }).getByRole("button", { name: "Lancer la relecture" }).click();
  await expect(page.getByText(/Lecture en cours : Fournisseur fictif 2 n° F-2\./)).toBeVisible();

  const other = await context.newPage();
  const second = await open(other);
  const batch = other.getByRole("region", { name: "Relire les factures avec l’agent IA" });
  await expect(batch.getByRole("status")).toHaveText("Relecture en cours dans un autre onglet. Mettez-la en pause là-bas pour la reprendre ici. 1 facture relue sur 3.");
  await expect(batch.getByRole("button", { name: "Reprendre la relecture" })).toBeDisabled();
  await expect(batch.getByRole("button", { name: "Abandonner la relecture" })).toBeDisabled();

  release();
  await expect(batch.getByRole("status")).toHaveText("Relecture terminée. 3 factures relues sur 3.");
  expect(second.calls.agent).toBe(0);
  expect(first.calls.agent).toBe(3);
});
