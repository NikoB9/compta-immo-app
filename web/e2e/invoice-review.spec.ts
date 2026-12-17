import { expect, test } from "@playwright/test";
import { reconcileDebours } from "../../packages/domain/src/reconcile-debours.js";

test("invoice review confirms visible fields without changing payments or pot balance", async ({ page }) => {
  const projectId = "project-review-test";
  const invoiceId = "invoice-review-test";
  let extractionStatus: "needs_review" | "confirmed" = "needs_review";
  await page.route("**/api/**", async (route) => {
    const request = route.request();
    const { pathname } = new URL(request.url());
    const json = (body: unknown) => route.fulfill({ json: body });
    if (pathname === "/api/auth/session") return json({
      email: "owner@example.invalid",
      workspaces: [{ workspace_id: "workspace-test", workspace_name: "Espace fictif", role: "owner" }],
      projects: [],
      buildings: [],
    });
    if (pathname === "/api/profile") return json({
      displayName: "Propriétaire fictif", email: "owner@example.invalid", addressLine1: "1 rue test",
      addressLine2: null, postalCode: "00000", locality: "Commune fictive", countryCode: "FR",
      partyStatus: "individual", companyName: null, siret: null,
    });
    if (pathname === "/api/projects") return json([{
      id: projectId, workspace_id: "workspace-test", building_id: "building-test",
      name: "Chantier fictif", status: "active", can_edit: true,
    }]);
    if (pathname === `/api/projects/${projectId}/invitations`) return json({ invitations: [] });
    if (pathname === `/api/projects/${projectId}/mandates`) return json([]);
    if (pathname === `/api/projects/${projectId}/invoices/${invoiceId}` && request.method() === "PATCH") {
      expect(request.postDataJSON()).toEqual({ action: "confirm_review", visibleFields: {
        supplierName: "Fournisseur test", invoiceNumber: "F-01", invoiceDate: "2026-12-01", totalCents: 5000,
      } });
      extractionStatus = "confirmed";
      return json({ extractionStatus, alreadyConfirmed: false });
    }
    if (pathname === `/api/projects/${projectId}/debours`) return json({
      project: { id: projectId, workspace_id: "workspace-test", building_id: "building-test", name: "Chantier fictif", status: "active", can_edit: true },
      attachments: [],
      invoices: [{
        id: invoiceId, supplierName: "Fournisseur test", invoiceNumber: "F-01", invoiceDate: "2026-12-01",
        totalCents: 5000, documentId: "document-test", extractionStatus, lineItems: [],
      }],
      allInvoices: [{ id: invoiceId, supplierName: "Fournisseur test", invoiceNumber: "F-01", invoiceDate: "2026-12-01", totalCents: 5000, documentId: "document-test" }],
      invoiceCount: 1,
      movements: [{
        id: "payment-test", movementType: "supplier_payment", occurredOn: "2026-12-02", amountCents: 2500,
        invoiceId, evidenceDocumentId: null, paidInCash: false, note: null, supplierName: "Fournisseur test",
        invoiceNumber: "F-01", invoiceTotalCents: 5000, invoiceDocumentId: "document-test",
        financialEntryId: null, paidBy: "mandatary", receivedBy: null,
      }],
      summary: reconcileDebours({
        advances: [], reimbursements: [], supplierRefunds: [], returns: [], invoices: [{ id: invoiceId, totalCents: 5000 }],
        supplierPayments: [{ amountCents: 2500, invoiceId, paidBy: "mandatary" }],
      }),
    });
    return route.fulfill({ status: 404, json: { error: "Not found" } });
  });

  await page.goto(`/chantiers?projectId=${projectId}`);
  const invoicePanel = page.locator('section[aria-labelledby="project-invoices-title"]');
  const invoiceRow = invoicePanel.getByRole("row").filter({ hasText: "Fournisseur test" }).filter({ hasText: "F-01" });
  await expect(invoiceRow).toHaveCount(1);
  await expect(invoiceRow).toContainText("Informations à vérifier");
  await expect(invoiceRow.getByRole("button", { name: "Confirmer les informations affichées" })).toBeVisible();
  const pot = page.locator('section[aria-labelledby="debours-balance-title"]');
  await expect(pot).toContainText("25,00 €");

  await invoiceRow.getByRole("button", { name: "Confirmer les informations affichées" }).click();
  await expect(invoiceRow).toContainText("Informations vérifiées");
  await expect(invoiceRow.getByRole("button", { name: "Confirmer les informations affichées" })).toHaveCount(0);
  await expect(page.getByRole("status")).toContainText("Les paiements et le solde du pot n’ont pas été modifiés");
  await expect(pot).toContainText("25,00 €");
  await expect(page.getByText(/La confirmation porte sur le fournisseur, la référence, la date et le total affichés/)).toBeVisible();
});
