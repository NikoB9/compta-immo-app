import { expect, test, type Page } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";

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
  await page.goto("/comptabilite");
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

  await page.goto("/comptabilite");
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
  await page.goto("/comptabilite");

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
  await page.getByLabel("Mot, fournisseur, référence ou désignation").fill("isolation");
  await page.getByRole("button", { name: "Rechercher" }).click();
  await expect(page.getByRole("heading", { name: /Résultats · 1/ })).toBeVisible();
  await expect(page.getByText("Extrait OCR fictif trouvé dans le document de test.")).toBeVisible();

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
  expect(links).toHaveLength(6);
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

async function openMobileProject(page: Page) {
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
    yourPartyRole: "mandant",
    signatures: [],
  };
  const projectPath = `/api/projects/${project.id}`;

  await page.setViewportSize({ width: 320, height: 740 });
  await page.route("**/api/**", async (route) => {
    const request = route.request();
    const { pathname } = new URL(request.url());
    if (pathname === "/api/auth/session") return route.fulfill({ json: session });
    if (pathname === "/api/profile") return route.fulfill({ json: profile });
    if (pathname === "/api/projects") return route.fulfill({ json: [project] });
    if (pathname === `${projectPath}/invitations`) return route.fulfill({ json: { invitations: [] } });
    if (pathname === `${projectPath}/mandates`) return route.fulfill({ json: [mandate] });
    if (pathname === `${projectPath}/invoices/${invoice.id}/lines/${line.id}` && request.method() === "PATCH") {
      const { description, reviewStatus } = request.postDataJSON();
      Object.assign(line, { description, reviewStatus });
      return route.fulfill({ json: line });
    }
    if (pathname === `${projectPath}/debours`) return route.fulfill({ json: {
      project,
      attachments: [{ id: "proof-test", filename: "justificatif-compta.pdf" }],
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
      summary: {
        mandataryOwesOwnerCents: 0,
        ownerOwesMandataryCents: 2_500,
        advanceAwaitingInvoiceCents: 0,
        paymentsAwaitingInvoiceCents: 0,
        cashHeldCents: 0,
      },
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
  await expect(invoiceForm.getByLabel("Fournisseur")).toBeEditable();
  await expect(invoiceForm.getByLabel("Fichier facture")).toBeVisible();
  await expect(invoiceForm.getByRole("button", { name: "Enregistrer la facture" })).toBeVisible();

  const disclosure = page.getByText("1 ligne(s)", { exact: true });
  await disclosure.focus();
  await disclosure.press("Enter");
  const lines = page.getByRole("region", { name: "Lignes reconnues de la facture" });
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

test("project reconciliation shows unfiltered invoices and separates invoice totals from linked payments", async ({ page }) => {
  await openMobileProject(page);
  const reconciliation = page.getByRole("region", { name: "Récapitulatif du chantier" });
  await expect(reconciliation.getByText("Autre facture fictive · TEST-2026-002")).toBeVisible();
  const mainInvoiceRow = reconciliation.getByRole("row", { name: /Facture · Fournisseur fictif.*TEST-2026-001/ });
  await expect(mainInvoiceRow).toContainText("125,00 €");
  await expect(mainInvoiceRow).toContainText("25,00 €");
  await expect(mainInvoiceRow).toContainText("100,00 € à payer avant remboursements");
  await expect(reconciliation.getByText("Compté dans le payé de la facture")).toBeVisible();
});

test("mobile project mandate draft and PDF actions stay accessible", async ({ page }) => {
  await openMobileProject(page);

  const mandates = page.getByRole("region", { name: "Mandats de débours" });
  await mandates.getByText("Créer un brouillon de mandat", { exact: true }).press("Enter");
  await expect(mandates.getByRole("textbox", { name: "Nom du mandant" })).toHaveValue("Propriétaire fictif");
  await expect(mandates.getByRole("textbox", { name: "Adresse du chantier" })).toHaveValue(/1 rue de test/);
  await expect(mandates.getByRole("button", { name: "Enregistrer le brouillon" })).toBeVisible();

  await mandates.getByText("Mandat fictif pour la rénovation · À signer · 0/2 signatures", { exact: true }).press("Enter");
  await expect(mandates.getByRole("heading", { name: "Mandat spécial de débours" })).toBeVisible();
  await expect(mandates.getByRole("checkbox", { name: /J’ai lu le mandat/ })).not.toBeChecked();
  await expect(mandates.getByRole("link", { name: "Ouvrir / imprimer le PDF versionné" })).toHaveAttribute(
    "href", "/api/projects/project-test/mandates/mandate-test/pdf?inline=1",
  );
  await expect(mandates.getByRole("link", { name: "Télécharger le PDF versionné" })).toHaveAttribute(
    "href", "/api/projects/project-test/mandates/mandate-test/pdf",
  );
  await expectAccessibleMobileProject(page);
});
