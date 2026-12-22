import { expect, test, type Page } from "@playwright/test";
import { reconcileDebours } from "../../packages/domain/src/reconcile-debours.js";

type MockInvoice = { id: string; supplierName: string; invoiceNumber: string | null; invoiceDate: string | null; totalCents: number; documentId: string; extractionStatus: string; receipted: boolean; lineItems: never[] };
type Allocation = { invoiceId: string; amountCents: number };

const secondInvoice: MockInvoice = {
  id: "invoice-two", supplierName: "Second fournisseur", invoiceNumber: "INV-2",
  invoiceDate: "2026-12-03", totalCents: 5_000, documentId: "document-two",
  extractionStatus: "needs_review", receipted: false, lineItems: [],
};

/** A fake API that keeps the invoices and movements it receives, so the page shows what was recorded. */
async function mockProject(page: Page, movements: Array<Record<string, unknown>>, extraInvoices: MockInvoice[] = []) {
  const project = {
    id: "project-test", workspace_id: "workspace-test", building_id: "building-test",
    name: "Chantier fictif", status: "active", can_edit: true, pinned: false,
  };
  const older = { ...project, id: "project-first", name: "Premier de la liste", pinned: false };
  const invoice: MockInvoice = {
    id: "invoice-test", supplierName: "Fournisseur fictif", invoiceNumber: "INV-1",
    invoiceDate: "2026-12-01", totalCents: 20_000, documentId: "document-test",
    extractionStatus: "needs_review", receipted: false, lineItems: [],
  };
  const invoices = [invoice, ...extraInvoices];
  const requests: Array<{ path: string; body: Record<string, unknown> }> = [];
  const profile = {
    displayName: "Propriétaire fictif", email: "test@example.invalid", addressLine1: "1 rue fictive",
    addressLine2: null, postalCode: "00000", locality: "Commune fictive", countryCode: "FR",
    partyStatus: "individual", companyName: null, siret: null,
  };
  const paidOn = (invoiceId: string) => movements.filter((movement) => movement.movementType === "supplier_payment" && movement.invoiceId === invoiceId)
    .reduce((total, movement) => total + (movement.amountCents as number), 0);

  await page.route("**/api/**", async (route) => {
    const request = route.request();
    const { pathname } = new URL(request.url());
    if (pathname === "/api/auth/session") return route.fulfill({ json: {
      workspaces: [{ workspace_id: "workspace-test", workspace_name: "Espace fictif", role: "owner" }],
      projects: [{ workspace_id: "workspace-test", project_id: project.id, project_name: project.name, status: project.status }],
      buildings: [{ workspace_id: "workspace-test", building_id: "building-test", building_label: "Bien fictif", active: true, address_line1: "1 rue fictive", address_line2: null, postal_code: "00000", locality: "Commune fictive" }],
    } });
    if (pathname === "/api/profile") return route.fulfill({ json: profile });
    if (pathname === "/api/projects" || pathname === "/api/projects?workspaceId=workspace-test") return route.fulfill({ json: [older, project] });
    if (pathname === `/api/projects/${project.id}/invitations`) return route.fulfill({ json: { invitations: [] } });
    if (pathname === `/api/projects/${project.id}/mandates`) return route.fulfill({ json: [
      { id: "mandate-ok", title: "Mandat importé fictif", status: "imported", imported: true, archivedAt: null, amountLimitCents: 50_000, amountLimitReviewStatus: "confirmed", mandateData: null, contentSha256: null, yourPartyRole: null, signatures: [] },
      { id: "mandate-pending", title: "Mandat à valider fictif", status: "imported", imported: true, archivedAt: null, amountLimitCents: 90_000, amountLimitReviewStatus: "needs_review", mandateData: null, contentSha256: null, yourPartyRole: null, signatures: [] },
    ] });
    if (pathname === "/api/projects/pinned") {
      project.pinned = request.postDataJSON().projectId === project.id;
      return route.fulfill({ json: request.postDataJSON() });
    }
    if (pathname === `/api/accounting/invoices/${invoice.id}/payments` && request.method() === "PATCH") {
      const { paymentId, paidBy } = request.postDataJSON();
      movements.find((movement) => movement.paymentId === paymentId)!.paidBy = paidBy;
      return route.fulfill({ json: { paidBy } });
    }
    if (pathname.endsWith("/project") && request.method() === "PUT") {
      const body = request.postDataJSON();
      requests.push({ path: pathname, body });
      const linked = movements.filter((movement) => movement.movementType === "reimbursement" && pathname.includes(`/${movement.invoiceId}/`));
      if (linked.length && !body.linkedReimbursements) {
        return route.fulfill({ status: 409, json: { error: "Choisissez ce que deviennent les remboursements liés.", linkedReimbursements: { count: linked.length, totalCents: 0 } } });
      }
      return route.fulfill({ json: { projectId: body.projectId } });
    }
    if (pathname === "/api/accounting/invoices/duplicates") return route.fulfill({ json: { duplicate: null } });
    if (pathname.endsWith("/ocr") && request.method() === "POST") return route.fulfill({ json: {} });
    if (pathname === "/api/documents" && request.method() === "POST") return route.fulfill({ status: 201, json: { id: `document-${requests.length + 1}` } });
    if (pathname === `/api/projects/${project.id}/invoices` && request.method() === "POST") {
      const body = request.postDataJSON();
      requests.push({ path: pathname, body });
      const id = invoices.some((item) => item.id === "invoice-new") ? `invoice-new-${invoices.length}` : "invoice-new";
      invoices.push({
        id, supplierName: body.supplierName, invoiceNumber: body.invoiceNumber || null, invoiceDate: body.invoiceDate || null,
        totalCents: body.totalCents, documentId: body.documentId, extractionStatus: "needs_review", receipted: body.receipted, lineItems: [],
      });
      return route.fulfill({ status: 201, json: { id, replayed: false } });
    }
    if (pathname.startsWith(`/api/projects/${project.id}/invoices/`) && request.method() === "PATCH") {
      const body = request.postDataJSON();
      invoices.find((item) => pathname.endsWith(`/${item.id}`))!.receipted = body.receipted;
      return route.fulfill({ json: { receipted: body.receipted, changed: true } });
    }
    if (pathname === `/api/projects/${project.id}/debours` && request.method() === "POST") {
      const body = request.postDataJSON();
      requests.push({ path: pathname, body });
      const allocations: Array<Allocation | { invoiceId: null; amountCents: number }> = body.allocations ?? [{ invoiceId: null, amountCents: body.amountCents }];
      for (const allocation of allocations) {
        const target = invoices.find((item) => item.id === allocation.invoiceId);
        if (body.type === "supplier_payment" && target && paidOn(target.id) + allocation.amountCents > target.totalCents) {
          return route.fulfill({ status: 409, json: { error: "Le paiement dépasserait le total de la facture." } });
        }
      }
      for (const allocation of allocations) {
        const target = invoices.find((item) => item.id === allocation.invoiceId);
        movements.push({
          id: `movement-${movements.length + 1}`, paymentId: body.type === "supplier_payment" ? `payment-${movements.length + 1}` : null, movementType: body.type, occurredOn: body.occurredOn,
          amountCents: allocation.amountCents, invoiceId: allocation.invoiceId, paidBy: body.paidBy ?? null,
          receivedBy: body.receivedBy ?? null, evidenceDocumentId: body.evidenceDocumentId ?? null, paidInCash: body.paidInCash,
          note: body.note, supplierName: target?.supplierName ?? null, invoiceNumber: target?.invoiceNumber ?? null,
          invoiceTotalCents: target?.totalCents ?? null, invoiceDocumentId: target?.documentId ?? null, invoiceReceipted: target?.receipted ?? false,
          financialEntryId: body.type === "supplier_payment" ? "entry-test" : null,
        });
      }
      return route.fulfill({ status: 201, json: { id: movements.at(-1)?.id } });
    }
    if (pathname === `/api/projects/${project.id}/debours`) {
      const filtered = new URL(request.url()).searchParams.has("q");
      for (const movement of movements) movement.invoiceReceipted = invoices.find((item) => item.id === movement.invoiceId)?.receipted ?? false;
      const summary = reconcileDebours({
        advances: movements.filter((movement) => movement.movementType === "advance").map(({ amountCents }) => ({ amountCents: amountCents as number })),
        reimbursements: movements.filter((movement) => movement.movementType === "reimbursement").map(({ amountCents }) => ({ amountCents: amountCents as number })),
        supplierRefunds: movements.filter((movement) => movement.movementType === "supplier_refund").map(({ amountCents, receivedBy }) => ({ amountCents: amountCents as number, receivedBy: receivedBy as "owner" | "mandatary" | "other" })),
        returns: movements.filter((movement) => movement.movementType === "return").map(({ amountCents }) => ({ amountCents: amountCents as number })),
        invoices: invoices.map(({ id, totalCents }) => ({ id, totalCents })),
        supplierPayments: movements.filter((movement) => movement.movementType === "supplier_payment").map(({ amountCents, invoiceId, paidBy }) => ({ amountCents: amountCents as number, invoiceId: invoiceId as string, paidBy: paidBy as "owner" | "mandatary" | "other" })),
      });
      return route.fulfill({ json: {
        project, invoices: filtered ? [] : invoices, allInvoices: invoices, invoiceCount: invoices.length, movements, summary,
        attachments: [],
      } });
    }
    return route.fulfill({ status: 404, json: { error: "Not found" } });
  });
  return { project, invoice, requests };
}

async function openProjectWithMandataryPayment(page: Page) {
  await mockProject(page, [{
    id: "movement-1", paymentId: "payment-1", movementType: "supplier_payment", occurredOn: "2026-12-10", amountCents: 6_907, invoiceId: "invoice-test",
    paidBy: "mandatary", receivedBy: null, evidenceDocumentId: null, paidInCash: false, note: null, supplierName: "Fournisseur fictif",
    invoiceNumber: "INV-1", invoiceTotalCents: 20_000, invoiceDocumentId: "document-test", financialEntryId: "entry-test",
  }]);
  await page.goto("/chantiers?projectId=project-test");
}

test("the pinned project opens first and its pot follows each movement", async ({ page }) => {
  const movements: Array<Record<string, unknown>> = [];
  const { project, invoice, requests } = await mockProject(page, movements);
  await page.goto(`/chantiers?projectId=${project.id}`);
  await page.getByRole("button", { name: "Épingler ce chantier" }).click();
  await expect(page.getByRole("button", { name: "Désépingler" })).toBeVisible();
  await page.goto("/chantiers");
  const pot = page.getByRole("region", { name: "Situation du pot de débours — Chantier fictif" });
  await expect(pot).toContainText("Personne ne doit d’argent");
  await expect(pot).toContainText("Plafond validé : 500,00 €. Utilisé : 0,00 €. Reste disponible : 500,00 €");
  await expect(pot).toContainText("1 mandat n’est pas compté");

  const form = page.locator("section[aria-labelledby='add-movement-title'] form");
  await form.getByLabel("Type").selectOption("advance");
  await form.getByLabel("Montant").fill("100,00");
  await form.getByLabel("Paiement en liquide").check();
  await form.getByRole("button", { name: "Ajouter le mouvement" }).click();
  await expect(pot).toContainText("Le mandataire détient encore 100,00 €");
  await expect(page.locator("section[aria-labelledby='add-movement-title']").getByRole("status")).toContainText("situation du pot est à jour");

  await page.getByLabel("Fournisseur, référence ou produit").fill("aucun résultat");
  await expect(page.getByRole("heading", { name: "Factures (0 / 1)" })).toBeVisible();
  await page.getByLabel("Fournisseur, référence ou produit").fill("");
  expect(requests.at(-1)?.body).toMatchObject({ type: "advance", amountCents: 10_000, paidInCash: true });
  expect(requests.at(-1)?.body).not.toHaveProperty("allocations");

  await form.getByLabel("Type").selectOption("supplier_payment");
  const invoiceAmount = form.getByLabel(`Montant pour ${invoice.supplierName} · ${invoice.invoiceNumber} (€)`);
  await form.getByRole("checkbox", { name: /Fournisseur fictif · INV-1/ }).check();
  // The amount left on the invoice and its date are proposed.
  await expect(invoiceAmount).toHaveValue("200,00");
  await expect(form.getByLabel("Date", { exact: true })).toHaveValue("2026-12-01");
  // The payer is never guessed.
  await expect(form.getByLabel("Payé par")).toHaveValue("");
  await invoiceAmount.fill("250,00");
  await form.getByLabel("Payé par").selectOption("owner");
  await form.getByRole("button", { name: "Ajouter le mouvement" }).click();
  await expect(page.locator("section[aria-labelledby='add-movement-title']").getByRole("alert")).toContainText("Le paiement dépasserait le total de la facture.");
  await invoiceAmount.fill("20,00");
  await form.getByRole("button", { name: "Ajouter le mouvement" }).click();
  await expect(page.getByText(/Paiement fournisseur · payé par le propriétaire/)).toBeVisible();
  await expect(pot).toContainText("Le mandataire détient encore 100,00 €");
  await expect(pot).toContainText("Utilisé : 0,00 €");
  expect(movements.at(-1)).toMatchObject({ movementType: "supplier_payment", invoiceId: invoice.id, amountCents: 2_000, occurredOn: "2026-12-01" });

  await form.getByLabel("Type").selectOption("supplier_payment");
  await form.getByRole("checkbox", { name: /Fournisseur fictif · INV-1/ }).check();
  await expect(invoiceAmount).toHaveValue("180,00");
  await invoiceAmount.fill("150,00");
  await form.getByLabel("Payé par").selectOption("mandatary");
  await form.getByRole("button", { name: "Ajouter le mouvement" }).click();
  await expect(pot).toContainText("Le propriétaire doit 50,00 € au mandataire");
  await expect(pot).toContainText("Utilisé : 150,00 €. Reste disponible : 350,00 €");
  await expect(pot.getByRole("img", { name: /Dépenses du chantier/ })).toHaveAccessibleName(/propriétaire, hors débours 20,00\s€, Payé par le mandataire, en débours 150,00\s€.*restant à payer 30,00\s€/);

  await form.getByLabel("Type").selectOption("supplier_payment");
  await pot.getByText("Le mandataire a été remboursé").click();
  await pot.getByRole("button", { name: "Enregistrer le remboursement" }).click();
  await expect(pot).toContainText("Personne ne doit d’argent");
  await expect(pot.getByRole("status")).toContainText("Mouvement enregistré");
  expect(movements.at(-1)).toMatchObject({ movementType: "reimbursement", amountCents: 5_000, note: "" });
  // Recording it from the pot leaves the draft of the other form alone.
  await expect(form.getByLabel("Type")).toHaveValue("supplier_payment");
});

test("a payment wrongly given to the mandatary is corrected from the pot", async ({ page }) => {
  await openProjectWithMandataryPayment(page);
  const pot = page.getByRole("region", { name: /Situation du pot de débours/ });
  await expect(pot).toContainText("Le propriétaire doit 69,07 € au mandataire");
  await pot.getByRole("button", { name: /Le propriétaire a payé les 69,07 €/ }).click();
  await expect(pot).toContainText("Personne ne doit d’argent");
  await expect(pot.getByRole("img", { name: /Dépenses du chantier/ })).toHaveAccessibleName(/propriétaire, hors débours 69,07\s€, Payé par le mandataire, en débours 0,00\s€/);
});

test("a refused project export is explained in the page, then the archive downloads", async ({ page }) => {
  await mockProject(page, []);
  let refused = true;
  await page.route("**/api/projects/project-test/export", (route) => refused
    ? route.fulfill({ status: 422, json: { error: "L’export dépasse la limite de 100 Mio." } })
    : route.fulfill({ body: "archive", contentType: "application/zip", headers: { "Content-Disposition": "attachment; filename*=UTF-8''Chantier-d%C3%A9t%C3%A9.zip" } }));
  await page.goto("/chantiers?projectId=project-test");
  const link = page.getByRole("link", { name: /export complet du chantier/ });
  await link.click();
  await expect(page.getByRole("alert").filter({ hasText: "limite de 100 Mio" })).toBeVisible();
  await expect(link).toBeVisible();

  refused = false;
  const download = page.waitForEvent("download");
  await link.click();
  expect((await download).suggestedFilename()).toBe("Chantier-dété.zip");
  await expect(page.getByText("limite de 100 Mio")).toHaveCount(0);
});

test("an invoice added with its payer is paid at once, and a receipted invoice is its proof", async ({ page }) => {
  const movements: Array<Record<string, unknown>> = [];
  const { project, requests } = await mockProject(page, movements);
  await page.goto(`/chantiers?projectId=${project.id}`);
  const section = page.locator("section[aria-labelledby='add-invoice-title']");
  const form = section.locator("form");
  await section.getByLabel("Fichier facture").setInputFiles({ name: "facture.png", mimeType: "image/png", buffer: Buffer.from("iVBORw0KGgo=", "base64") });
  await expect(form.getByRole("button", { name: "Enregistrer la facture" })).toBeEnabled({ timeout: 60_000 });
  await form.getByLabel("Fournisseur").fill("Quincaillerie fictive");
  await form.getByLabel("Date de facture").fill("2026-12-05");
  await form.getByLabel("Total de la facture").fill("80,00");
  await expect(form.getByLabel("Payée par")).toHaveValue("");
  await form.getByLabel("Payée par").selectOption("mandatary");
  // The payment date follows the invoice date until it is typed.
  await expect(form.getByLabel("Date du paiement")).toHaveValue("2026-12-05");
  await form.getByLabel("Facture acquittée (vaut preuve de paiement)").check();
  await form.getByRole("button", { name: "Enregistrer la facture" }).click();

  await expect(page.getByRole("status").filter({ hasText: "Facture et paiement enregistrés" })).toBeVisible();
  expect(requests.find((request) => request.path.endsWith("/invoices"))?.body).toMatchObject({ supplierName: "Quincaillerie fictive", totalCents: 8_000, receipted: true });
  expect(requests.find((request) => request.path.endsWith("/debours"))?.body).toMatchObject({
    type: "supplier_payment", occurredOn: "2026-12-05", paidBy: "mandatary", allocations: [{ invoiceId: "invoice-new", amountCents: 8_000 }],
  });
  const pot = page.getByRole("region", { name: /Situation du pot de débours/ });
  await expect(pot).toContainText("Le propriétaire doit 80,00 € au mandataire");
  const movementRows = page.getByRole("region", { name: /^Mouvements/ }).first();
  await expect(movementRows).toContainText("Facture acquittée, vaut preuve");
  // The recorded invoice leaves the block.
  await expect(form).toHaveCount(0);
});

const pngFile = (name: string) => ({ name, mimeType: "image/png", buffer: Buffer.from("iVBORw0KGgo=", "base64") });

test("several invoice files give one form each, and all of them are recorded at once", async ({ page }) => {
  const { project, requests } = await mockProject(page, []);
  await page.goto(`/chantiers?projectId=${project.id}`);
  const section = page.locator("section[aria-labelledby='add-invoice-title']");
  await section.getByLabel("Fichier facture").setInputFiles([pngFile("plomberie.png"), pngFile("peinture.png"), pngFile("erreur.png")]);
  await expect(section.locator("form")).toHaveCount(3);
  await section.getByRole("button", { name: "Retirer erreur.png" }).click();
  await expect(section.getByRole("group", { name: "erreur.png" })).toHaveCount(0);

  for (const [name, supplier, total] of [["plomberie.png", "Plombier fictif", "120,00"], ["peinture.png", "Peintre fictif", "45,50"]]) {
    const draft = section.getByRole("group", { name });
    await expect(draft.getByRole("button", { name: "Enregistrer la facture" })).toBeEnabled({ timeout: 60_000 });
    await draft.getByLabel("Fournisseur").fill(supplier);
    await draft.getByLabel("Total de la facture").fill(total);
  }
  await section.getByRole("button", { name: "Tout enregistrer (2)" }).click();

  await expect(section.locator("form")).toHaveCount(0);
  await expect(section.getByRole("status")).toContainText("plomberie.png : Facture enregistrée");
  await expect(section.getByRole("status")).toContainText("peinture.png : Facture enregistrée");
  expect(requests.filter((request) => request.path.endsWith("/invoices")).map((request) => request.body)).toMatchObject([
    { supplierName: "Plombier fictif", totalCents: 12_000 }, { supplierName: "Peintre fictif", totalCents: 4_550 },
  ]);
  await expect(page.getByRole("heading", { name: "Factures (3)" })).toBeVisible();
});

test("several proof files give one movement each, with its proof attached", async ({ page }) => {
  const movements: Array<Record<string, unknown>> = [];
  const { project, requests } = await mockProject(page, movements);
  await page.goto(`/chantiers?projectId=${project.id}`);
  const section = page.locator("section[aria-labelledby='add-movement-title']");
  // The empty movement nobody typed in gives its place to the files.
  await section.getByLabel("Justificatifs").setInputFiles([pngFile("virement-1.png"), pngFile("virement-2.png")]);
  await expect(section.locator("form")).toHaveCount(2);
  for (const [name, amount] of [["virement-1.png", "100,00"], ["virement-2.png", "30,00"]]) {
    await section.getByRole("group", { name }).getByLabel("Montant").fill(amount);
  }
  await section.getByRole("button", { name: "Tout enregistrer (2)" }).click();

  await expect(section.getByRole("status")).toContainText("virement-2.png : Mouvement enregistré");
  // One empty movement stays open for the next one.
  await expect(section.locator("form")).toHaveCount(1);
  await expect(section.getByRole("group", { name: "Mouvement sans justificatif" })).toBeVisible();
  expect(movements).toMatchObject([{ movementType: "advance", amountCents: 10_000 }, { movementType: "advance", amountCents: 3_000 }]);
  expect(movements.every((movement) => movement.evidenceDocumentId)).toBe(true);
  expect(requests.filter((request) => request.path.endsWith("/debours"))).toHaveLength(2);

  await section.getByRole("button", { name: "Ajouter un mouvement sans justificatif" }).click();
  await expect(section.locator("form")).toHaveCount(2);
  await section.getByRole("button", { name: "Retirer Mouvement sans justificatif" }).first().click();
  await expect(section.locator("form")).toHaveCount(1);
});

test("two invoices are paid in one movement, then one reimbursement settles both", async ({ page }) => {
  const movements: Array<Record<string, unknown>> = [];
  const { project, requests } = await mockProject(page, movements, [secondInvoice]);
  await page.goto(`/chantiers?projectId=${project.id}`);
  const form = page.locator("section[aria-labelledby='add-movement-title'] form");
  await form.getByLabel("Type").selectOption("supplier_payment");
  await expect(form.getByLabel("Montant", { exact: true })).toHaveCount(0);
  await form.getByRole("checkbox", { name: /Fournisseur fictif · INV-1/ }).check();
  await form.getByRole("checkbox", { name: /Second fournisseur · INV-2/ }).check();
  // The date of the first checked invoice stays.
  await expect(form.getByLabel("Date", { exact: true })).toHaveValue("2026-12-01");
  await expect(form.getByLabel("Montant pour Second fournisseur · INV-2 (€)")).toHaveValue("50,00");
  await expect(form.locator("output")).toContainText("250,00");
  await form.getByLabel("Payé par").selectOption("mandatary");
  await form.getByRole("button", { name: "Ajouter le mouvement" }).click();

  const pot = page.getByRole("region", { name: /Situation du pot de débours/ });
  await expect(pot).toContainText("Le propriétaire doit 250,00 € au mandataire");
  expect(requests.at(-1)?.body).toMatchObject({ type: "supplier_payment", allocations: [
    { invoiceId: "invoice-test", amountCents: 20_000 }, { invoiceId: "invoice-two", amountCents: 5_000 },
  ] });
  expect(movements).toHaveLength(2);
  const invoices = page.getByRole("region", { name: /^Factures/ }).first();
  await expect(invoices).toContainText("Reste 200,00 € à rembourser au mandataire");

  await pot.getByText("Le mandataire a été remboursé").click();
  // Both invoices still to reimburse are checked, so the reimbursement is linked to their payments.
  await expect(pot.getByRole("checkbox", { name: /Fournisseur fictif · INV-1/ })).toBeChecked();
  await expect(pot.getByRole("checkbox", { name: /Second fournisseur · INV-2/ })).toBeChecked();
  await expect(pot.getByLabel("Montant remboursé (€)")).toHaveCount(0);
  await pot.getByRole("button", { name: "Enregistrer le remboursement" }).click();
  await expect(pot).toContainText("Personne ne doit d’argent");
  expect(requests.at(-1)?.body).toMatchObject({ type: "reimbursement", allocations: [
    { invoiceId: "invoice-test", amountCents: 20_000 }, { invoiceId: "invoice-two", amountCents: 5_000 },
  ] });
  await expect(invoices.getByText("Remboursé au mandataire")).toHaveCount(2);
  await expect(page.getByRole("region", { name: /^Mouvements/ }).first()).toContainText("Remboursement au mandataire");
});

test("moving an invoice asks what its linked reimbursements become", async ({ page }) => {
  const movements: Array<Record<string, unknown>> = [{
    id: "movement-1", paymentId: "payment-1", movementType: "supplier_payment", occurredOn: "2026-12-10", amountCents: 6_907, invoiceId: "invoice-test",
    paidBy: "mandatary", receivedBy: null, evidenceDocumentId: null, paidInCash: false, note: null, supplierName: "Fournisseur fictif",
    invoiceNumber: "INV-1", invoiceTotalCents: 20_000, invoiceDocumentId: "document-test", financialEntryId: "entry-test",
  }, {
    id: "movement-2", paymentId: null, movementType: "reimbursement", occurredOn: "2026-12-11", amountCents: 6_907, invoiceId: "invoice-test",
    paidBy: null, receivedBy: null, evidenceDocumentId: null, paidInCash: false, note: null, supplierName: "Fournisseur fictif",
    invoiceNumber: "INV-1", invoiceTotalCents: 20_000, invoiceDocumentId: "document-test", financialEntryId: null,
  }];
  const { project, requests } = await mockProject(page, movements);
  await page.goto(`/chantiers?projectId=${project.id}`);
  const invoices = page.getByRole("region", { name: /^Factures/ }).first();
  await expect(invoices).toContainText("Remboursé au mandataire");
  await invoices.getByText("Changer de chantier").click();
  const choices = invoices.getByRole("group", { name: /1 remboursement au mandataire est lié/ });
  // Nothing is chosen in advance.
  for (const name of ["Garder les remboursements dans ce chantier, sans lien", "Supprimer les remboursements liés", "Déplacer les remboursements avec la facture"]) {
    await expect(choices.getByRole("radio", { name })).not.toBeChecked();
  }
  // A detached invoice has no project to take them to.
  await invoices.getByLabel("Nouveau chantier").selectOption("");
  await expect(choices.getByRole("radio", { name: "Déplacer les remboursements avec la facture" })).toHaveCount(0);
  await invoices.getByLabel("Nouveau chantier").selectOption("project-first");
  await choices.getByRole("radio", { name: "Déplacer les remboursements avec la facture" }).check();
  await invoices.getByRole("button", { name: "Confirmer le changement" }).click();
  await expect(page.getByRole("status").filter({ hasText: "Facture déplacée" })).toBeVisible();
  expect(requests.at(-1)?.body).toMatchObject({ projectId: "project-first", linkedReimbursements: "move" });
});
