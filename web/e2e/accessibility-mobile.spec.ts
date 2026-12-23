import { expect, test, type Page } from "@playwright/test";
import { reconcileDebours } from "../../packages/domain/src/reconcile-debours.js";
import AxeBuilder from "@axe-core/playwright";

function makeTextPdf(text: string) {
  const escapedText = text.replaceAll("\\", "\\\\").replaceAll("(", "\\(").replaceAll(")", "\\)");
  const stream = `BT /F1 14 Tf 50 750 Td (${escapedText}) Tj ET`;
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>",
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
    `<< /Length ${Buffer.byteLength(stream, "ascii")} >>\nstream\n${stream}\nendstream`,
  ];
  let document = "%PDF-1.4\n";
  const offsets = [0];
  for (const [index, object] of objects.entries()) {
    offsets.push(Buffer.byteLength(document, "ascii"));
    document += `${index + 1} 0 obj\n${object}\nendobj\n`;
  }
  const xrefOffset = Buffer.byteLength(document, "ascii");
  document += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (const offset of offsets.slice(1)) document += `${String(offset).padStart(10, "0")} 00000 n \n`;
  document += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF`;
  return Buffer.from(document, "ascii");
}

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
    if (pathname === "/api/accounting/review-notes") return json([]);
    if (pathname === "/api/accounting/tax-profiles") return json(null);
    return route.fulfill({ status: 404, contentType: "application/json", body: "{}" });
  });
}

test("link a previously imported invoice to an active project without uploading it again", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 740 });
  await mockAccountingApi(page);
  const project = { workspace_id: "workspace-test", building_id: invoice.buildingId, project_id: "work", project_name: "Cuisine", status: "active" };
  await page.route("**/api/auth/session", (route) => route.fulfill({ json: { ...session, projects: [
    project, { ...project, project_id: "other", building_id: "elsewhere" }, { ...project, project_id: "old", status: "closed" },
  ] } }));
  let linked = false;
  await page.route("**/api/accounting/invoices?*", (route) => route.fulfill({ json: [
    linked ? { ...invoice, projectId: "work", projectName: "Cuisine" } : invoice,
  ] }));
  await page.route("**/api/documents/document-test/project", (route) => {
    expect(route.request().postDataJSON()).toEqual({ workspaceId: "workspace-test", projectId: "work", invoiceId: invoice.id });
    linked = true;
    return route.fulfill({ json: { payments: 1 } });
  });
  await page.goto("/comptabilite?onglet=factures");
  await page.getByRole("button", { name: /^Plus d’actions/ }).click();
  await page.getByText("Rattacher au chantier", { exact: true }).click();
  const select = page.getByLabel("Chantier destinataire");
  await expect(select.locator("option")).toHaveCount(2);
  await select.selectOption("work");
  await page.getByRole("button", { name: "Confirmer le partage" }).click();
  await expect(page.getByRole("link", { name: "Cuisine", exact: true })).toHaveAttribute("href", "/chantiers?projectId=work");
  await expect(page.getByText("Rattacher au chantier", { exact: true })).toHaveCount(0);
});

test("share a ledger attachment without creating a payment and refresh on return", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 740 });
  await mockAccountingApi(page);
  const project = { workspace_id: "workspace-test", building_id: invoice.buildingId, project_id: "work", project_name: "Cuisine", status: "active" };
  await page.route("**/api/auth/session", (route) => route.fulfill({ json: { ...session, projects: [project] } }));
  await page.route("**/api/accounting/invoices?*", (route) => route.fulfill({ json: [] }));
  let projectId: string | null = null;
  let filename = "ticket.pdf";
  await page.route("**/api/accounting/entries?*", (route) => {
    const year = Number(new URL(route.request().url()).searchParams.get("year"));
    return route.fulfill({ json: [{
      id: "receipt", buildingRef: invoice.buildingId, taxYear: year, occurredOn: `${year}-02-01`,
      description: "Ticket fictif", entryType: "expense", amountCents: 500, reviewStatus: "needs_review",
      documents: [{ id: "receipt-doc", originalFilename: filename, projectId }],
    }] });
  });
  await page.route("**/api/documents/receipt-doc/project", (route) => {
    expect(route.request().postDataJSON()).toEqual({ workspaceId: "workspace-test", projectId: "work", entryRef: "receipt" });
    projectId = "work";
    return route.fulfill({ json: { payments: 0 } });
  });
  await page.goto("/comptabilite");
  await page.getByRole("button", { name: "Plus d’actions : Ticket fictif" }).click();
  await page.getByText("Rattacher au chantier", { exact: true }).click();
  await expect(page.getByText(/Aucun mouvement ne sera créé/)).toBeVisible();
  await page.getByLabel("Chantier destinataire").selectOption("work");
  await page.getByRole("button", { name: "Confirmer le partage" }).click();
  await expect(page.getByRole("link", { name: "Cuisine" })).toHaveAttribute("href", "/chantiers?projectId=work");
  filename = "ticket-actualise.pdf";
  await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
  await expect(page.getByRole("link", { name: filename })).toBeVisible();
});

test("mobile accounting controls and disclosures meet the 44 px target", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 740 });
  await mockAccountingApi(page);
  for (const tab of ["ecritures", "factures", "revue", "reglages"]) {
    await page.goto(`/comptabilite?onglet=${tab}`);
    await expect(page.getByRole("tabpanel")).toBeVisible();
    if (tab === "factures") await page.getByRole("button", { name: /^Payer/ }).click();
    // A checkbox is tapped through its whole label.
    const tooSmall = await page.locator("main").locator("button, select, input, summary").evaluateAll((elements) => elements
      .filter((element) => element.checkVisibility() && ((element.matches("[type=checkbox]") && element.closest("label")) || element).getBoundingClientRect().height < 44)
      .map((element) => element.outerHTML.slice(0, 120)));
    expect(tooSmall).toEqual([]);
    const overflowing = await page.locator("html, main *").evaluateAll((elements) => elements
      .filter((element) => element.checkVisibility() && !element.closest("thead") && element.scrollWidth > element.clientWidth + 1 && getComputedStyle(element).display !== "inline")
      .map((element) => element.outerHTML.slice(0, 120)));
    expect(overflowing).toEqual([]);
  }
});

test("invoice cards keep the table semantics on phones", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 740 });
  await mockAccountingApi(page);
  await page.goto("/comptabilite?onglet=factures");

  const table = page.getByRole("table", { name: /^Factures de/ });
  await expect(table.getByRole("columnheader")).toHaveText(["Date", "Facture", "Bien", "Paiement", "Total", "Actions"]);
  const row = table.getByRole("row", { name: /TEST-2026-001/ });
  await expect(row.getByRole("cell")).toHaveCount(6);
  await expect(row).toHaveCSS("display", "grid");
});

test("deleted invoices stay available after reload and can be restored explicitly", async ({ page }) => {
  await mockAccountingApi(page);
  let restored = false;
  const deletedInvoice = {
    id: invoice.id,
    supplierName: invoice.supplierName,
    invoiceNumber: invoice.invoiceNumber,
    invoiceDate: invoice.invoiceDate,
    totalCents: invoice.totalCents,
    documentId: invoice.documentId,
    filename: invoice.filename,
    deletedAt: "2026-12-10T12:00:00.000Z",
    buildingLabel: "Bien fictif",
  };

  await page.route("**/api/accounting/invoices?*", (route) => route.fulfill({ json: restored ? [invoice] : [] }));
  await page.route("**/api/accounting/invoices/deleted?*", (route) => route.fulfill({ json: restored ? [] : [deletedInvoice] }));
  await page.route(`**/api/accounting/invoices/${invoice.id}`, async (route) => {
    expect(route.request().method()).toBe("POST");
    restored = true;
    return route.fulfill({ json: { restored: true } });
  });

  await page.goto("/comptabilite?onglet=factures");
  await expect(page.getByText("Factures supprimées (1)")).toBeVisible();
  const deletedInvoices = page.locator("details").filter({ has: page.locator("summary").filter({ hasText: "Factures supprimées" }) });
  await page.getByText("Factures supprimées (1)").click();
  await expect(deletedInvoices.getByText(invoice.supplierName, { exact: false })).toBeVisible();
  await page.getByRole("button", { name: "Rétablir", exact: true }).click();
  await expect(page.getByText("Factures supprimées (0)")).toBeVisible();
  await expect(deletedInvoices.getByText(invoice.supplierName, { exact: false })).toHaveCount(0);
  await expect(page.getByRole("link", { name: invoice.filename })).toBeVisible();

  await page.reload();
  await expect(page.getByText("Factures supprimées (0)")).toBeVisible();
  const restoredDeletedInvoices = page.locator("details").filter({ has: page.locator("summary").filter({ hasText: "Factures supprimées" }) });
  await page.getByText("Factures supprimées (0)").click();
  await expect(restoredDeletedInvoices.getByText(invoice.supplierName, { exact: false })).toHaveCount(0);
  await expect(page.getByRole("link", { name: invoice.filename })).toBeVisible();
});

test("accounting page has no WCAG 2.2 A/AA violations on mobile", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 740 });
  await mockAccountingApi(page);
  for (const tab of ["ecritures", "factures", "revue", "reglages"]) {
    await page.goto(`/comptabilite?onglet=${tab}`);
    await expect(page.getByRole("tabpanel")).toBeVisible();
    if (tab === "factures") await page.getByRole("button", { name: /^Plus d’actions/ }).click();
    const results = await new AxeBuilder({ page })
      .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"])
      .analyze();
    expect(results.violations.map(({ id, nodes }) => ({ id, elements: nodes.map(({ target, failureSummary }) => ({ target, failureSummary })) }))).toEqual([]);
  }
});

test("document search stays accessible and reflows with long OCR results", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 740 });
  await page.route("**/api/auth/session", (route) => route.fulfill({
    status: 200,
    contentType: "application/json",
    body: JSON.stringify({
      workspaces: [{ workspace_id: "workspace-test", workspace_name: "Espace fictif" }],
      projects: [],
    }),
  }));
  await page.route("**/api/search?**", (route) => route.fulfill({
    status: 200,
    contentType: "application/json",
    body: JSON.stringify({
      invoices: [{
        type: "invoice",
        invoiceId: "invoice-search-test",
        year: 2026,
        supplierName: "Fournisseur avec un nom long pour vérifier le reflow mobile",
        invoiceNumber: "TEST-2026-002",
        invoiceDate: "2026-12-01",
        amountCents: 12500,
        documentId: "document-search-test",
        filename: "justificatif-travaux-isolation-avec-nom-de-fichier-tres-long.pdf",
        buildingLabel: "Bien fictif",
        addressLine1: "1 rue de test",
        postalCode: "00000",
        locality: "Commune fictive",
        unitRef: null,
        projectId: null,
        projectName: null,
        ocrStatus: "completed",
        excerpt: "Extrait OCR fictif trouvé dans le document de test.",
      }],
      entries: [],
    }),
  }));
  await page.goto("/recherche");
  await page.getByLabel("Mots, fournisseur, référence ou montant").fill("isolation");
  await page.getByRole("button", { name: "Rechercher" }).click();
  await expect(page.getByRole("heading", { name: /Résultats · 1/ })).toBeVisible();
  await expect(page.getByText("Extrait OCR fictif trouvé dans le document de test.")).toBeVisible();
  await expect(page.getByRole("link", { name: "Ouvrir dans la comptabilité" })).toHaveAttribute("href", "/comptabilite?onglet=factures&annee=2026&espace=workspace-test&ligne=invoice-search-test");

  const horizontalOverflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(horizontalOverflow).toBe(0);

  const results = await new AxeBuilder({ page })
    .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"])
    .analyze();
  expect(results.violations.map(({ id, impact, description, nodes }) => ({
    id,
    impact,
    description,
    elements: nodes.map(({ target, failureSummary }) => ({ target, failureSummary })),
  }))).toEqual([]);
});

async function openProfile(page: Page) {
  await page.route("**/api/profile", (route) => route.fulfill({
    status: 200,
    contentType: "application/json",
    body: JSON.stringify({
      displayName: "Utilisateur fictif",
      email: "test@example.invalid",
      addressLine1: null,
      addressLine2: null,
      postalCode: null,
      locality: null,
      countryCode: "FR",
      partyStatus: "individual",
      companyName: null,
      siret: null,
    }),
  }));
  await page.goto("/profil");
  await expect(page.getByRole("heading", { name: "Identité et coordonnées" })).toBeVisible();
}

test("keyboard focus outlines fit in a short profile viewport", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 200 });
  await openProfile(page);
  await page.getByRole("link", { name: "Profil", exact: true }).focus();
  const controls = await page.locator("main form :is(input, select, button)").all();
  expect(controls.length).toBeGreaterThan(0);
  for (const control of controls) {
    await page.keyboard.press("Tab");
    await expect(control).toBeFocused();
    const clearance = await control.evaluate((element) => {
      const { top, bottom } = element.getBoundingClientRect();
      const style = getComputedStyle(element);
      const outline = parseFloat(style.outlineWidth) + parseFloat(style.outlineOffset);
      return Math.min(top, window.innerHeight - bottom) - outline;
    });
    expect(clearance).toBeGreaterThanOrEqual(0);
  }
});

test("profile fields have programmatic labels and pass the WCAG 2.2 A/AA audit", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 740 });
  await openProfile(page);
  await expect(page.getByLabel("SIRET")).toHaveAttribute("inputmode", "numeric");

  await page.keyboard.press("Tab");
  const skipLink = page.getByRole("link", { name: "Passer au contenu principal" });
  await expect(skipLink).toBeFocused();
  await expect(skipLink).toBeVisible();
  const navigation = page.getByRole("navigation", { name: "Navigation principale" });
  const links = await navigation.getByRole("link").all();
  expect(links).toHaveLength(7);
  for (const link of links) {
    await expect(link).toBeInViewport({ ratio: 1 });
    await page.keyboard.press("Tab");
    await expect(link).toBeFocused();
  }
  for (let index = links.length; index > 0; index--) {
    await page.keyboard.press("Shift+Tab");
  }
  await expect(skipLink).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(page.locator("#main-content")).toBeFocused();

  const horizontalOverflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(horizontalOverflow).toBe(0);

  const results = await new AxeBuilder({ page })
    .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"])
    .analyze();
  expect(results.violations.map(({ id, impact, description, nodes }) => ({
    id,
    impact,
    description,
    elements: nodes.map(({ target, failureSummary }) => ({ target, failureSummary })),
  }))).toEqual([]);
});

test("property edit and add-address forms remain usable on mobile", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 740 });
  await page.route("**/api/auth/session", (route) => route.fulfill({
    status: 200,
    contentType: "application/json",
    body: JSON.stringify({
      workspaces: [{ workspace_id: "workspace-test", workspace_name: "Espace fictif", role: "owner" }],
      buildings: [{
        workspace_id: "workspace-test",
        building_id: "building-test",
        building_label: "Bien fictif",
        address_line1: "1 rue de test",
        address_line2: null,
        postal_code: "00000",
        locality: "Commune fictive",
        active: true,
        units: [{ id: "unit-test", reference: "Appartement 1", description: null, active: true }],
      }],
    }),
  }));
  await page.goto("/biens");
  await expect(page.getByRole("heading", { name: "Adresses enregistrées" })).toBeVisible();
  await expect(page.getByLabel("Nom ou repère du bien")).toBeVisible();
  await expect(page.getByText("Bien fictif")).toBeVisible();

  const horizontalOverflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(horizontalOverflow).toBe(0);

  const results = await new AxeBuilder({ page })
    .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"])
    .analyze();
  expect(results.violations.map(({ id, impact, description, nodes }) => ({
    id,
    impact,
    description,
    elements: nodes.map(({ target, failureSummary }) => ({ target, failureSummary })),
  }))).toEqual([]);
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

async function openMobileProject(page: Page, options: {
  withInitialMandate?: boolean;
  signedMandate?: boolean;
  savedSignature?: boolean;
  beforeMandatePatch?: (action: string) => Promise<void>;
  onMandateSign?: (body: Record<string, unknown>) => void;
} = {}) {
  const project = {
    id: "project-test",
    workspace_id: "workspace-test",
    building_id: "building-test",
    name: "Rénovation d’un appartement fictif",
    status: "active",
    can_edit: true,
  };
  const profile = {
    displayName: "Propriétaire fictif",
    email: session.email,
    addressLine1: "2 rue de test",
    addressLine2: null,
    postalCode: "00000",
    locality: "Commune fictive",
    countryCode: "FR",
    partyStatus: "individual",
    companyName: null,
    siret: null,
    signatureImageAvailable: Boolean(options.savedSignature),
    signatureImageUpdatedAt: options.savedSignature ? "2026-12-15T12:00:00.000Z" : null,
  };
  const line = {
    id: "line-test",
    lineNumber: 1,
    description: "Peinture intérieure finition satinée",
    quantity: "2",
    unit: "L",
    unitPriceCents: 6250,
    amountBasis: "after_tax",
    taxRateBasisPoints: null,
    taxAmountCents: null,
    lineTotalCents: 12500,
    sourcePage: 1,
    confidence: "0.91",
    source: "local_ocr",
    reviewStatus: "needs_review",
  };
  const mandate = {
    id: "mandate-test",
    title: "Mandat fictif pour la rénovation",
    status: "to_sign",
    mandateData: {
      parties: {
        mandant: { name: profile.displayName, email: profile.email, address: profile.addressLine1 },
        mandataire: {
          name: "Mandataire fictif",
          email: "mandataire.renovation.appartement@example.invalid",
          address: "3 rue de test",
        },
      },
      project: { purpose: "Réfection des murs", address: "1 rue de test, 00000 Commune fictive" },
      amountLimitCents: 50000,
      authorizedMaterials: ["Peinture", "Enduit"],
      terms: "Conserver les justificatifs d’achat.",
      effectiveOn: "2026-12-01",
      expiresOn: "2026-12-31",
    },
    contentSha256: "abcdef0123456789".repeat(4),
    yourPartyRole: "mandant" as const,
    signatures: [] as Array<{ partyRole: "mandant" | "mandataire"; signerEmail: string; signerName: string; signedAt: string; signatureImageDocumentId: string | null }>,
  };
  if (options.signedMandate) {
    mandate.status = "signed";
    mandate.signatures.push({ partyRole: "mandant", signerEmail: profile.email, signerName: profile.displayName,
      signedAt: "2026-12-15T12:00:00.000Z", signatureImageDocumentId: null });
  }
  type MandateMock = {
    id: string;
    title: string;
    status: string;
    mandateData: unknown;
    contentSha256: string | null;
    yourPartyRole: "mandant" | "mandataire" | null;
    signatures: Array<{ partyRole: "mandant" | "mandataire"; signerEmail: string; signerName: string; signedAt: string; signatureImageDocumentId: string | null }>;
    imported?: boolean;
    archivedAt?: string | null;
    sourceDocumentId?: string | null;
    originalFilename?: string;
    amountLimitCents?: number | null;
    amountLimitReviewStatus?: "needs_review" | "confirmed" | null;
    amountLimitEvidence?: string | null;
  };
  const mandateRecords: MandateMock[] = options.withInitialMandate === false ? [] : [mandate];
  const projectPath = `/api/projects/${project.id}`;

  await page.setViewportSize({ width: 320, height: 740 });
  await page.route("**/api/**", async (route) => {
    const request = route.request();
    const { pathname } = new URL(request.url());
    if (pathname === "/api/auth/session") return route.fulfill({ json: session });
    if (pathname === "/api/profile") return route.fulfill({ json: profile });
    if (pathname === "/api/projects") return route.fulfill({ json: [project] });
    if (pathname === `${projectPath}/invitations`) return route.fulfill({ json: { invitations: [] } });
    if (pathname === `${projectPath}/mandates` && request.method() === "GET") {
      const includeArchived = new URL(request.url()).searchParams.get("includeArchived") === "1";
      return route.fulfill({ json: mandateRecords.filter((item) => includeArchived || !item.archivedAt) });
    }
    if (pathname === `${projectPath}/mandates` && request.method() === "POST") {
      const body = request.postDataJSON();
      const parties = body.mandateData.parties;
      if ([parties.mandant, parties.mandataire].some((party: { partyStatus: string; companyName: string | null; siret: string | null }) =>
        party.partyStatus === "individual" && (party.companyName === "" || party.siret === ""))) {
        return route.fulfill({ status: 422, json: { error: "Les champs facultatifs doivent être vides ou nuls." } });
      }
      if (body.title === "Erreur fictive") return route.fulfill({ status: 422, json: { error: "Erreur de création fictive." } });
      const created = {
        ...mandate,
        id: "mandate-created",
        title: body.title,
        mandateData: body.mandateData,
        status: "draft",
        imported: false,
        archivedAt: null,
        yourPartyRole: "mandant" as const,
        signatures: [],
      };
      mandateRecords.unshift(created);
      return route.fulfill({ status: 201, json: created });
    }
    if (pathname === `${projectPath}/mandates/import` && request.method() === "POST") {
      const multipart = request.postDataBuffer()?.toString("utf8") ?? "";
      const amountMatch = multipart.match(/name="amountLimitCents"\r\n\r\n(\d+)/);
      const evidenceMatch = multipart.match(/name="amountLimitEvidence"\r\n\r\n([^\r\n]+)/);
      const imported = {
        ...mandate,
        id: "mandate-imported",
        title: multipart.match(/name="title"\r\n\r\n([^\r\n]+)/)?.[1] ?? "PDF importé",
        mandateData: null,
        contentSha256: null,
        status: "imported",
        imported: true,
        sourceDocumentId: "mandate-pdf",
        originalFilename: "mandate.pdf",
        amountLimitCents: amountMatch ? Number(amountMatch[1]) : null,
        amountLimitReviewStatus: amountMatch ? "needs_review" as const : null,
        amountLimitEvidence: evidenceMatch?.[1] ?? null,
        archivedAt: null,
        yourPartyRole: null,
        signatures: [],
      };
      mandateRecords.unshift(imported);
      return route.fulfill({ status: 201, json: imported });
    }
    if (pathname.startsWith(`${projectPath}/mandates/`) && request.method() === "PATCH") {
      const id = pathname.split("/").at(-1);
      const target = mandateRecords.find((item) => item.id === id);
      if (!target) return route.fulfill({ status: 404, json: { error: "Mandat introuvable" } });
      const body = request.postDataJSON();
      await options.beforeMandatePatch?.(body.action);
      if (body.action === "edit") {
        if (target.signatures.length || !["draft", "to_sign"].includes(target.status) || target.archivedAt) {
          return route.fulfill({ status: 409, json: { error: "Ce mandat a été signé ou archivé. Il ne peut plus être modifié." } });
        }
        target.title = body.title;
        target.mandateData = body.mandateData;
        target.contentSha256 = "fedcba9876543210".repeat(4);
        target.status = "draft";
      }
      if (body.action === "ready_to_sign") target.status = "to_sign";
      if (body.action === "archive") target.archivedAt = "2026-12-15T12:00:00.000Z";
      if (body.action === "restore") target.archivedAt = null;
      if (body.action === "review_amount") {
        target.amountLimitCents = body.amountLimitCents;
        target.amountLimitReviewStatus = "confirmed";
      }
      return route.fulfill({ json: { action: body.action } });
    }
    if (pathname === `${projectPath}/mandates/mandate-test/sign` && request.method() === "POST") {
      const body = request.postDataJSON() as Record<string, unknown>;
      options.onMandateSign?.(body);
      mandate.status = "signed";
      mandate.signatures.push({ partyRole: "mandant", signerEmail: profile.email, signerName: String(body.signerName),
        signedAt: "2026-12-16T12:00:00.000Z", signatureImageDocumentId: options.savedSignature ? "signature-copy" : null });
      return route.fulfill({ json: { signedAt: "2026-12-16T12:00:00.000Z", signatureImageDocumentId: options.savedSignature ? "signature-copy" : null } });
    }
    if (pathname === `${projectPath}/invoices/${invoice.id}/lines/${line.id}` && request.method() === "PATCH") {
      const { description, reviewStatus } = request.postDataJSON();
      Object.assign(line, { description, reviewStatus });
      return route.fulfill({ json: line });
    }
    if (pathname === `${projectPath}/debours`) return route.fulfill({ json: {
      project,
      attachments: [{ id: "proof-test", filename: "justificatif-compta.pdf" }],
      documents: [{ id: "quote-test", filename: "S2H_Devis_fictif_2026-07-26_2807-2026_renovation_deuxieme_etage.pdf", addedAt: "2026-07-26T10:00:00.000Z", sharedBy: "Propriétaire fictif" }],
      invoices: [{
        id: invoice.id,
        supplierName: invoice.supplierName,
        invoiceNumber: invoice.invoiceNumber,
        invoiceDate: invoice.invoiceDate,
        totalCents: invoice.totalCents,
        documentId: invoice.documentId,
        extractionStatus: "needs_review",
        lineItems: [line],
      }],
      allInvoices: [
        { id: invoice.id, supplierName: invoice.supplierName, invoiceNumber: invoice.invoiceNumber, invoiceDate: invoice.invoiceDate, totalCents: invoice.totalCents, documentId: invoice.documentId },
        { id: "invoice-outside-filter", supplierName: "Autre facture fictive", invoiceNumber: "TEST-2026-002", invoiceDate: "2026-12-02", totalCents: 8_000, documentId: "document-other" },
      ],
      invoiceCount: 2,
      movements: [{
        id: "payment-test", movementType: "supplier_payment", occurredOn: "2026-12-03", amountCents: 2_500,
        invoiceId: invoice.id, evidenceDocumentId: "proof-test", paidInCash: false, note: null,
        supplierName: invoice.supplierName, invoiceNumber: invoice.invoiceNumber, invoiceTotalCents: invoice.totalCents,
        invoiceDocumentId: invoice.documentId, financialEntryId: "entry-payment", paidBy: "mandatary", receivedBy: null,
      }],
      summary: reconcileDebours({
        advances: [], reimbursements: [], supplierRefunds: [], returns: [], invoices: [{ id: invoice.id, totalCents: invoice.totalCents }],
        supplierPayments: [{ amountCents: 2_500, invoiceId: invoice.id, paidBy: "mandatary" }],
      }),
    } });
    return route.fulfill({ status: 404, json: {} });
  });
  await page.goto("/chantiers");
}

async function expectAccessibleMobileProject(page: Page) {
  const { horizontalOverflow, layout, overflowingElements } = await page.evaluate(() => {
    const viewportWidth = document.documentElement.clientWidth;
    const overflowingElements = [...document.querySelectorAll("body *")]
      .map((element) => {
        const bounds = element.getBoundingClientRect();
        const style = window.getComputedStyle(element);
        let ancestor = element.parentElement;
        let clipped = false;
        while (ancestor && ancestor !== document.body) {
          const ancestorStyle = window.getComputedStyle(ancestor);
          const ancestorBounds = ancestor.getBoundingClientRect();
          if (["auto", "scroll", "hidden", "clip"].includes(ancestorStyle.overflowX) && bounds.right > ancestorBounds.right + 1) {
            clipped = true;
            break;
          }
          ancestor = ancestor.parentElement;
        }
        return {
          element: `${element.tagName.toLowerCase()}${element.id ? `#${element.id}` : ""}${typeof element.className === "string" && element.className ? `.${element.className.trim().replace(/\s+/g, ".")}` : ""}`,
          right: Math.round(bounds.right),
          width: Math.round(bounds.width),
          visible: element.checkVisibility({ checkOpacity: true, visibilityProperty: true }),
          clipped,
          display: style.display,
          text: element.textContent?.trim().slice(0, 100),
        };
      })
      .filter((element) => element.visible && !element.clipped && element.right > viewportWidth + 1)
      .sort((left, right) => right.right - left.right)
      .slice(0, 12);
    return {
      horizontalOverflow: document.documentElement.scrollWidth - viewportWidth,
      layout: {
        viewportWidth,
        innerWidth: window.innerWidth,
        documentWidth: document.documentElement.scrollWidth,
        scrollX: window.scrollX,
      },
      overflowingElements,
    };
  });
  expect(horizontalOverflow, JSON.stringify({ layout, overflowingElements })).toBe(0);

  const results = await new AxeBuilder({ page })
    .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"])
    .analyze();
  expect(results.violations.map(({ id, impact, description, nodes }) => ({
    id,
    impact,
    description,
    elements: nodes.map(({ target, failureSummary }) => ({ target, failureSummary })),
  }))).toEqual([]);
}

test("mobile project invoice and OCR review controls stay accessible", async ({ page }) => {
  await openMobileProject(page);
  await expect(page.getByRole("link", { name: "justificatif-compta.pdf" })).toHaveAttribute("href", "/api/documents/proof-test");

  const invoiceForm = page.getByRole("region", { name: "Ajouter une facture au chantier" });
  await invoiceForm.getByLabel("Fichier facture").setInputFiles({ name: "facture.png", mimeType: "image/png", buffer: Buffer.from("iVBORw0KGgo=", "base64") });
  await expect(invoiceForm.getByLabel("Fournisseur")).toBeEditable();
  await expect(invoiceForm.getByRole("button", { name: "Enregistrer la facture" })).toBeEnabled({ timeout: 60_000 });

  const disclosure = page.getByText("1 ligne(s)", { exact: true });
  await disclosure.focus();
  await disclosure.press("Enter");
  const lines = page.getByRole("region", { name: "Lignes reconnues de la facture" });
  await expect(lines.getByRole("cell", { name: "2 L", exact: true })).toBeVisible();
  await expect(page.getByText("Les lignes correspondent au total de la facture.")).toBeVisible();
  await expect(lines.getByRole("cell", { name: "À vérifier", exact: true })).toBeVisible();
  await lines.getByText("Corriger", { exact: true }).press("Enter");

  const description = lines.getByRole("textbox", { name: "Désignation" });
  await expect(description).toHaveValue("Peinture intérieure finition satinée");
  await expect(lines.getByRole("combobox", { name: "Revue" })).toHaveValue("needs_review");
  await expectAccessibleMobileProject(page);

  await description.fill("Peinture intérieure satinée blanche");
  await lines.getByRole("button", { name: "Enregistrer", exact: true }).click();
  await expect(page.getByRole("status")).toContainText("Ligne mise à jour");
  await expect(lines.getByRole("cell", { name: "Peinture intérieure satinée blanche" })).toBeVisible();
});

test("mobile project documents keep long names inside the screen and their controls accessible", async ({ page }) => {
  await openMobileProject(page);
  const documents = page.getByRole("region", { name: "Documents du chantier (1)" });
  await expect(documents.getByRole("link", { name: /S2H_Devis_fictif/ })).toHaveAttribute("href", "/api/documents/quote-test");
  await expect(documents.getByRole("link", { name: "justificatif-compta.pdf" })).toBeVisible();
  const tooSmall = await documents.locator("button, input").evaluateAll((elements) => elements
    .filter((element) => element.getBoundingClientRect().height < 44).map((element) => element.outerHTML.slice(0, 120)));
  expect(tooSmall).toEqual([]);
  await expectAccessibleMobileProject(page);
  await documents.screenshot({ path: test.info().outputPath("documents-chantier.png") });
});

test("the pot explains its debt and shows the spending of every invoice, listed once", async ({ page }) => {
  await openMobileProject(page);
  const pot = page.getByRole("region", { name: /Situation du pot de débours/ });
  await expect(pot).toContainText("Le propriétaire doit 25,00 € au mandataire");
  await expect(pot).toContainText(/Fournisseur fictif.* : 25,00\s€ le 03\/12\/2026/);
  // 100,00 € left on the visible invoice and 80,00 € on the one outside the filter.
  await expect(pot.getByRole("img", { name: /Dépenses du chantier/ })).toHaveAccessibleName(/Payé par le mandataire, en débours 25,00\s€.*Factures restant à payer 180,00\s€/);
  const invoiceRow = page.getByRole("region", { name: /^Factures \(/ }).getByRole("row", { name: /TEST-2026-001/ }).first();
  await expect(invoiceRow).toContainText("Reste 100,00 € à payer");
});

test("mobile project mandate draft and PDF actions stay accessible", async ({ page }) => {
  await openMobileProject(page);

  const mandates = page.getByRole("region", { name: "Mandats de débours" });
  await mandates.getByText("Créer un brouillon de mandat", { exact: true }).press("Enter");
  await expect(mandates.getByRole("textbox", { name: "Nom du mandant" })).toHaveValue("Propriétaire fictif");
  await expect(mandates.getByRole("textbox", { name: "Adresse du chantier" })).toHaveValue(/1 rue de test/);
  await expect(mandates.getByRole("button", { name: "Enregistrer le brouillon" })).toBeVisible();

  const mandateSummary = mandates.locator("details.mandate-print summary").filter({ hasText: "Mandat fictif pour la rénovation" });
  await expect(mandateSummary).toContainText("À signer · 0/2 signatures");
  await expect(mandates.getByRole("heading", { level: 3, name: "Mandats à valider ou à signer" })).toBeVisible();
  await mandateSummary.press("Enter");
  await expect(mandates.getByRole("heading", { name: "Mandat spécial de débours" })).toBeVisible();
  await expect(mandates.getByRole("checkbox", { name: /J’ai lu le mandat/ })).not.toBeChecked();
  await expect(mandates.getByRole("link", { name: "Ouvrir / imprimer le PDF versionné" })).toHaveAttribute(
    "href", "/api/projects/project-test/mandates/mandate-test/pdf?inline=1",
  );
  await expect(mandates.getByRole("link", { name: "Ouvrir / imprimer le PDF versionné" })).toHaveCSS("text-decoration-line", "underline");
  await expect(mandates.getByRole("link", { name: "Télécharger le PDF versionné" })).toHaveAttribute(
    "href", "/api/projects/project-test/mandates/mandate-test/pdf",
  );
  await expect(page.getByRole("link", { name: /Télécharger l.*export complet du chantier/ })).toHaveCSS("text-decoration-line", "underline");
  await expectAccessibleMobileProject(page);
});

test("an owner can create a visible draft, prepare it for signing, archive it, and restore it", async ({ page }) => {
  let releaseArchive!: () => void;
  let signalArchive!: () => void;
  const archiveStarted = new Promise<void>((resolve) => { signalArchive = resolve; });
  await openMobileProject(page, { withInitialMandate: false, beforeMandatePatch: async (action) => {
    if (action === "archive") {
      signalArchive();
      await new Promise<void>((resolve) => { releaseArchive = resolve; });
    }
  } });
  const mandates = page.getByRole("region", { name: "Mandats de débours" });
  const draftDisclosure = mandates.locator("details").filter({ hasText: "Créer un brouillon de mandat" });
  await draftDisclosure.locator("summary").press("Enter");
  const draftForm = draftDisclosure.locator("form");
  await draftForm.locator('input[name="mandataireName"]').fill("Mandataire de test");
  await draftForm.locator('input[name="mandataireEmail"]').fill("mandataire@example.invalid");
  await draftForm.locator('input[name="mandataireAddress"]').fill("3 rue fictive");
  await draftForm.locator('input[name="purpose"]').fill("Travaux de peinture");
  await draftForm.locator('input[name="amountLimit"]').fill("1 200,00");
  await draftForm.locator('textarea[name="materials"]').fill("Peinture");
  await draftForm.locator('input[name="expiresOn"]').fill("2027-01-31");
  await draftForm.locator('input[name="title"]').fill("Erreur fictive");
  await draftForm.getByRole("button", { name: "Enregistrer le brouillon" }).click();
  await expect(draftDisclosure.getByRole("alert")).toContainText("Erreur de création fictive");
  await draftForm.locator('input[name="title"]').fill("Mandat de débours - rénovation test");
  await draftForm.getByRole("button", { name: "Enregistrer le brouillon" }).click();

  const mandate = mandates.locator("details.mandate-print").filter({ hasText: "Mandat de débours" });
  await expect(mandate).toContainText("Brouillon · 0/2 signatures");
  await mandate.locator(":scope > summary").click();
  await mandate.getByRole("button", { name: "Préparer à la signature" }).click();
  await expect(mandate).toContainText("À signer · 0/2 signatures");
  const editor = mandate.locator("details.mandate-editor");
  await editor.locator("summary").click();
  const editForm = editor.locator("form");
  await editForm.locator('input[name="purpose"]').fill("Travaux révisés avant signature");
  await editForm.getByRole("button", { name: "Enregistrer les modifications" }).click();
  await expect(mandate).toContainText("Brouillon · 0/2 signatures");
  await expect(mandate).toContainText("Brouillon modifié et enregistré");
  await mandate.getByRole("button", { name: "Préparer à la signature" }).click();
  await expect(mandate).toContainText("À signer · 0/2 signatures");

  await mandate.getByRole("button", { name: "Mettre à la corbeille" }).click();
  await archiveStarted;
  await expect(draftForm.getByRole("button", { name: "Enregistrer le brouillon" })).toBeEnabled();
  releaseArchive();
  await expect(mandate).toHaveCount(0);
  await mandates.getByRole("button", { name: "Afficher la corbeille" }).click();
  await expect(mandates.getByRole("button", { name: "Masquer la corbeille" })).toHaveAttribute("aria-pressed", "true");
  await expect(mandates.getByRole("heading", { level: 3, name: "Corbeille" })).toBeVisible();
  const archivedMandate = mandates.locator("details.mandate-print").filter({ hasText: "Mandat de débours" });
  await expect(archivedMandate).toContainText("Archivé");
  await archivedMandate.locator(":scope > summary").click();
  await archivedMandate.getByRole("button", { name: "Restaurer depuis la corbeille" }).click();
  await expect(archivedMandate).toContainText("À signer · 0/2 signatures");
  await expect(mandates.getByRole("heading", { level: 3, name: "Mandats à valider ou à signer" })).toBeVisible();
  await expect(mandates.getByRole("heading", { level: 3, name: "Corbeille" })).toHaveCount(0);
});

test("an owner can create an individual draft with empty optional business fields and edit its active draft", async ({ page }) => {
  await openMobileProject(page, { withInitialMandate: false });
  const mandates = page.getByRole("region", { name: "Mandats de débours" });
  const draftDisclosure = mandates.locator("details").filter({ hasText: "Créer un brouillon de mandat" });
  await draftDisclosure.locator("summary").press("Enter");
  const draftForm = draftDisclosure.locator("form");
  await draftForm.locator('input[name="mandataireName"]').fill("Mandataire sans société");
  await draftForm.locator('input[name="mandataireEmail"]').fill("mandataire@example.invalid");
  await draftForm.locator('input[name="mandataireAddress"]').fill("3 rue fictive");
  await draftForm.locator('input[name="purpose"]').fill("Travaux de peinture");
  await draftForm.locator('input[name="amountLimit"]').fill("1 200,00");
  await draftForm.locator('textarea[name="materials"]').fill("Peinture");
  await draftForm.locator('input[name="expiresOn"]').fill("2027-01-31");
  await draftForm.getByRole("button", { name: "Enregistrer le brouillon" }).click();

  await expect(draftDisclosure.getByRole("status")).toContainText("Brouillon créé");
  const mandate = mandates.locator("details.mandate-print").filter({ hasText: "Mandat de débours" });
  await expect(mandate).toContainText("Brouillon · 0/2 signatures");
  await mandate.locator(":scope > summary").click();
  const editor = mandate.locator("details.mandate-editor");
  await editor.locator("summary").click();
  const editForm = editor.locator("form");
  await expect(editForm.locator('input[name="mandataireName"]')).toHaveValue("Mandataire sans société");
  await editForm.locator('input[name="title"]').fill("Mandat corrigé");
  await editForm.locator('input[name="purpose"]').fill("Travaux corrigés");
  await editForm.getByRole("button", { name: "Enregistrer les modifications" }).click();

  const updatedMandate = mandates.locator("details.mandate-print").filter({ hasText: "Mandat corrigé" });
  await expect(updatedMandate).toContainText("Brouillon · 0/2 signatures");
  await expect(updatedMandate).toContainText("Travaux corrigés");
  await expect(updatedMandate.getByRole("status")).toContainText("Brouillon modifié et enregistré");
});

test("a signed mandate cannot be edited", async ({ page }) => {
  await openMobileProject(page, { signedMandate: true });
  const mandates = page.getByRole("region", { name: "Mandats de débours" });
  await expect(mandates.getByRole("heading", { level: 3, name: "Mandats signés et mandats importés" })).toBeVisible();
  const mandate = mandates.locator("details.mandate-print").filter({ hasText: "Mandat fictif pour la rénovation" });
  await mandate.locator("summary").click();
  await expect(mandate.getByText("Modifier le mandat", { exact: true })).toHaveCount(0);

  const response = await page.evaluate(async () => {
    const result = await fetch("/api/projects/project-test/mandates/mandate-test", {
      method: "PATCH", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "edit", title: "Ne doit pas changer", mandateData: {} }),
    });
    return { status: result.status, body: await result.json() };
  });
  expect(response.status).toBe(409);
  await expect(mandate).toContainText("Mandat fictif pour la rénovation");
});

test("an owner can explicitly use their saved profile signature for one mandate", async ({ page }) => {
  let signPayload: Record<string, unknown> | null = null;
  await openMobileProject(page, { savedSignature: true, onMandateSign: (body) => { signPayload = body; } });
  const mandates = page.getByRole("region", { name: "Mandats de débours" });
  const mandate = mandates.locator("details.mandate-print").filter({ hasText: "Mandat fictif pour la rénovation" });
  await mandate.locator(":scope > summary").click();
  const signForm = mandate.locator("form").filter({ has: page.getByRole("button", { name: "Signer ce mandat" }) });
  const savedSignature = signForm.getByLabel("Utiliser l’image personnelle enregistrée dans mon profil pour ce mandat");
  await expect(savedSignature).not.toBeChecked();
  const oneTimeImage = signForm.getByLabel("Image ponctuelle de signature (facultative)");
  await expect(oneTimeImage).toBeEnabled();
  await savedSignature.check();
  await expect(oneTimeImage).toBeDisabled();
  await signForm.getByLabel(/J’ai lu le mandat/).check();
  await signForm.getByRole("button", { name: "Signer ce mandat" }).click();
  await expect(mandate).toContainText("Signé · 1/2 signatures");
  expect(signPayload).toEqual({ partyRole: "mandant", signerName: "Propriétaire fictif", consent: true, useSavedSignature: true });
});

test("a PDF text ceiling is editable before import and remains marked for review", async ({ page }) => {
  await openMobileProject(page, { withInitialMandate: false });
  const mandates = page.getByRole("region", { name: "Mandats de débours" });
  const importDisclosure = mandates.locator("details").filter({ hasText: "Importer un mandat PDF déjà reçu" });
  await importDisclosure.locator("summary").press("Enter");
  const importForm = importDisclosure.locator("form");
  await importForm.locator('input[name="title"]').fill("Mandat avec plafond fictif");
  await importForm.locator('input[name="file"]').setInputFiles({
    name: "mandate.pdf",
    mimeType: "application/pdf",
    buffer: makeTextPdf("Plafond maximal autorise TTC : 250,00 EUR"),
  });
  await expect(importForm.getByText(/Proposition OCR locale, page 1/)).toBeVisible({ timeout: 15_000 });
  await expect(importForm.locator('input[name="amountLimit"]')).toHaveValue("250,00");
  await expect(importForm.getByText(/Source : texte PDF, page 1/)).toBeVisible();

  await importForm.locator('input[name="amountLimit"]').fill("275,00");
  await importForm.getByRole("button", { name: "Importer le mandat" }).click();

  const imported = mandates.locator("details.mandate-print").filter({ hasText: "Mandat avec plafond fictif" });
  await expect(mandates.getByRole("heading", { level: 3, name: "Mandats signés et mandats importés" })).toBeVisible();
  await expect(mandates.getByRole("heading", { level: 3, name: "Mandats à valider ou à signer" })).toHaveCount(0);
  await expect(imported).toContainText("Importé");
  await expect(imported).toContainText("275,00");
  await expect(imported).toContainText("proposition OCR à vérifier");
  await imported.locator("summary").click();
  await expect(imported.getByRole("textbox", { name: "Vérifier / corriger le plafond (€)" })).toHaveValue("275,00");
});
