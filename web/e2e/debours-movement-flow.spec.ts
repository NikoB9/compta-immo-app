import { expect, test, type Page } from "@playwright/test";
import { reconcileDebours } from "../../packages/domain/src/reconcile-debours.js";

async function mockProject(page: Page, movements: Array<Record<string, unknown>>) {
  const project = {
    id: "project-test", workspace_id: "workspace-test", building_id: "building-test",
    name: "Chantier fictif", status: "active", can_edit: true, pinned: false,
  };
  const older = { ...project, id: "project-first", name: "Premier de la liste", pinned: false };
  const invoice = {
    id: "invoice-test", supplierName: "Fournisseur fictif", invoiceNumber: "INV-1",
    invoiceDate: "2026-12-01", totalCents: 20_000, documentId: "document-test",
    extractionStatus: "needs_review", lineItems: [],
  };
  const profile = {
    displayName: "Propriétaire fictif", email: "test@example.invalid", addressLine1: "1 rue fictive",
    addressLine2: null, postalCode: "00000", locality: "Commune fictive", countryCode: "FR",
    partyStatus: "individual", companyName: null, siret: null,
  };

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
    if (pathname === `/api/projects/${project.id}/debours` && request.method() === "POST") {
      const body = request.postDataJSON();
      if (body.type === "supplier_payment" && body.amountCents > invoice.totalCents) {
        return route.fulfill({ status: 409, json: { error: "Le paiement dépasserait le total de la facture." } });
      }
      if (body.type === "advance") {
        expect(body.invoiceId).toBeNull();
        expect(body.paidInCash).toBe(true);
      }
      movements.push({
        id: `movement-${movements.length + 1}`, paymentId: body.type === "supplier_payment" ? `payment-${movements.length + 1}` : null, movementType: body.type, occurredOn: body.occurredOn,
        amountCents: body.amountCents, invoiceId: body.invoiceId, paidBy: body.paidBy ?? null,
        receivedBy: body.receivedBy ?? null, evidenceDocumentId: null, paidInCash: body.paidInCash,
        note: body.note, supplierName: body.type === "supplier_payment" ? invoice.supplierName : null,
        invoiceNumber: body.type === "supplier_payment" ? invoice.invoiceNumber : null,
        invoiceTotalCents: body.type === "supplier_payment" ? invoice.totalCents : null,
        invoiceDocumentId: body.type === "supplier_payment" ? invoice.documentId : null,
        financialEntryId: body.type === "supplier_payment" ? "entry-test" : null,
      });
      return route.fulfill({ status: 201, json: { id: movements.at(-1)?.id } });
    }
    if (pathname === `/api/projects/${project.id}/debours`) {
      const filtered = new URL(request.url()).searchParams.has("q");
      const summary = reconcileDebours({
        advances: movements.filter((movement) => movement.movementType === "advance").map(({ amountCents }) => ({ amountCents: amountCents as number })),
        reimbursements: movements.filter((movement) => movement.movementType === "reimbursement").map(({ amountCents }) => ({ amountCents: amountCents as number })),
        supplierRefunds: movements.filter((movement) => movement.movementType === "supplier_refund").map(({ amountCents, receivedBy }) => ({ amountCents: amountCents as number, receivedBy: receivedBy as "owner" | "mandatary" | "other" })),
        returns: movements.filter((movement) => movement.movementType === "return").map(({ amountCents }) => ({ amountCents: amountCents as number })),
        invoices: [{ id: invoice.id, totalCents: invoice.totalCents }],
        supplierPayments: movements.filter((movement) => movement.movementType === "supplier_payment").map(({ amountCents, invoiceId, paidBy }) => ({ amountCents: amountCents as number, invoiceId: invoiceId as string, paidBy: paidBy as "owner" | "mandatary" | "other" })),
      });
      return route.fulfill({ json: {
        project, invoices: filtered ? [] : [invoice], allInvoices: [invoice], invoiceCount: 1, movements, summary,
        attachments: [],
      } });
    }
    return route.fulfill({ status: 404, json: { error: "Not found" } });
  });
  return { project, invoice };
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
  const { project, invoice } = await mockProject(page, movements);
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
  await form.getByLabel("Type").selectOption("supplier_payment");
  await form.getByLabel("Facture liée").selectOption(invoice.id);
  // The payer is never guessed.
  await expect(form.getByLabel("Payé par")).toHaveValue("");
  await form.getByLabel("Montant").fill("250,00");
  await form.getByLabel("Payé par").selectOption("owner");
  await form.getByRole("button", { name: "Ajouter le mouvement" }).click();
  await expect(page.locator("section[aria-labelledby='add-movement-title']").getByRole("alert")).toContainText("Le paiement dépasserait le total de la facture.");
  await form.getByLabel("Montant").fill("20,00");
  await form.getByRole("button", { name: "Ajouter le mouvement" }).click();
  await expect(page.getByText(/Paiement fournisseur · payé par le propriétaire/)).toBeVisible();
  await expect(pot).toContainText("Le mandataire détient encore 100,00 €");
  await expect(pot).toContainText("Utilisé : 0,00 €");

  await form.getByLabel("Type").selectOption("supplier_payment");
  await form.getByLabel("Montant").fill("150,00");
  await form.getByLabel("Facture liée").selectOption(invoice.id);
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
