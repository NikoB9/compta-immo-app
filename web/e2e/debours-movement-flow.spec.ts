import { expect, test } from "@playwright/test";
import { reconcileDebours } from "../../packages/domain/src/reconcile-debours.js";

test("the debours pot refreshes after an advance and follows the selected supplier payer", async ({ page }) => {
  const project = {
    id: "project-test", workspace_id: "workspace-test", building_id: "building-test",
    name: "Chantier fictif", status: "active", can_edit: true,
  };
  const invoice = {
    id: "invoice-test", supplierName: "Fournisseur fictif", invoiceNumber: "INV-1",
    invoiceDate: "2026-12-01", totalCents: 20_000, documentId: "document-test",
    extractionStatus: "needs_review", lineItems: [],
  };
  const movements: Array<Record<string, unknown>> = [];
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
    if (pathname === "/api/projects" || pathname === "/api/projects?workspaceId=workspace-test") return route.fulfill({ json: [project] });
    if (pathname === `/api/projects/${project.id}/invitations`) return route.fulfill({ json: { invitations: [] } });
    if (pathname === `/api/projects/${project.id}/mandates`) return route.fulfill({ json: [] });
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
        id: `movement-${movements.length + 1}`, movementType: body.type, occurredOn: body.occurredOn,
        amountCents: body.amountCents, invoiceId: body.invoiceId, paidBy: body.paidBy ?? "mandatary",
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

  await page.goto("/chantiers");
  const pot = page.getByRole("region", { name: "Situation du pot de débours — Chantier fictif" });
  const potCash = () => pot.locator("p").filter({ hasText: /Solde de trésorerie du pot/ });
  await expect(potCash()).toContainText("0,00");
  const form = page.locator("section[aria-labelledby='add-movement-title'] form");
  await form.getByLabel("Type").selectOption("advance");
  await form.getByLabel("Montant").fill("100,00");
  await form.getByLabel("Paiement en liquide").check();
  await form.getByRole("button", { name: "Ajouter le mouvement" }).click();
  await expect(potCash()).toContainText("100,00");
  await expect(page.locator("section[aria-labelledby='add-movement-title']").getByRole("status")).toContainText("situation du pot a été actualisée");

  await page.getByLabel("Fournisseur, référence ou produit").fill("aucun résultat");
  await expect(page.getByRole("heading", { name: "Factures (0 / 1)" })).toBeVisible();
  await form.getByLabel("Type").selectOption("supplier_payment");
  await form.getByLabel("Montant").fill("250,00");
  await form.getByLabel("Facture liée").selectOption(invoice.id);
  await form.getByLabel("Payé par").selectOption("owner");
  await form.getByRole("button", { name: "Ajouter le mouvement" }).click();
  await expect(page.locator("section[aria-labelledby='add-movement-title']").getByRole("alert")).toContainText("Le paiement dépasserait le total de la facture.");
  await form.getByLabel("Montant").fill("20,00");
  await form.getByRole("button", { name: "Ajouter le mouvement" }).click();
  await expect(potCash()).toContainText("100,00");
  await expect(page.getByText(/Paiement fournisseur · payé par le propriétaire/)).toBeVisible();

  await form.getByLabel("Type").selectOption("supplier_payment");
  await form.getByLabel("Montant").fill("30,00");
  await form.getByLabel("Facture liée").selectOption(invoice.id);
  await form.getByLabel("Payé par").selectOption("mandatary");
  await form.getByRole("button", { name: "Ajouter le mouvement" }).click();
  await expect(potCash()).toContainText("70,00");
  await expect(pot.locator("p").filter({ hasText: /Avances sans facture/ })).toContainText("70,00");
  await expect(page.getByText(/Paiement fournisseur · payé par le mandataire/)).toBeVisible();
});
