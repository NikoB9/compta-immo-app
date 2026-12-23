import { expect, test, type Page } from "@playwright/test";
import { reconcileDebours } from "../../packages/domain/src/reconcile-debours.js";

const quote = { id: "quote-test", filename: "Devis_fictif_2026-07-26.pdf", addedAt: "2026-07-26T10:00:00.000Z", sharedBy: "Propriétaire fictif" };

/** A fake API that keeps the documents it receives. `canEdit` false plays a guest of the project. */
async function mockProject(page: Page, canEdit: boolean) {
  const project = { id: "project-test", workspace_id: "workspace-test", building_id: "building-test", name: "Chantier fictif", status: "active", can_edit: canEdit };
  const documents = [quote];
  const sent: Array<{ method: string; path: string; filename?: string; body?: unknown }> = [];
  await page.route("**/api/**", async (route) => {
    const request = route.request();
    const { pathname } = new URL(request.url());
    if (pathname === "/api/auth/session") return route.fulfill({ json: {
      workspaces: canEdit ? [{ workspace_id: "workspace-test", workspace_name: "Espace fictif", role: "owner" }] : [],
      projects: [{ workspace_id: "workspace-test", project_id: project.id, project_name: project.name, status: "active" }],
      buildings: [],
    } });
    if (pathname === "/api/projects") return route.fulfill({ json: [project] });
    if (pathname === `/api/projects/${project.id}/invitations`) return route.fulfill({ json: { invitations: [] } });
    if (pathname === `/api/projects/${project.id}/mandates`) return route.fulfill({ json: [] });
    if (pathname === "/api/documents" && request.method() === "POST") {
      const filename = decodeURIComponent(request.headers()["x-document-filename"]);
      sent.push({ method: "POST", path: pathname, filename });
      if (filename.endsWith(".exe.pdf")) return route.fulfill({ status: 415, json: { error: "Type de fichier refusé." } });
      const id = `document-${documents.length + 1}`;
      documents.unshift({ id, filename, addedAt: "2026-12-20T10:00:00.000Z", sharedBy: "Propriétaire fictif" });
      return route.fulfill({ status: 201, json: { id, originalFilename: filename } });
    }
    if (pathname.startsWith("/api/documents/") && pathname.endsWith("/project") && request.method() === "DELETE") {
      const id = pathname.split("/")[3];
      sent.push({ method: "DELETE", path: pathname, body: request.postDataJSON() });
      documents.splice(documents.findIndex((document) => document.id === id), 1);
      return route.fulfill({ json: { projectId: null } });
    }
    if (pathname === `/api/projects/${project.id}/debours`) return route.fulfill({ json: {
      project, invoices: [], allInvoices: [], invoiceCount: 0, movements: [], attachments: [], documents,
      summary: reconcileDebours({ advances: [], reimbursements: [], supplierRefunds: [], returns: [], invoices: [], supplierPayments: [] }),
    } });
    return route.fulfill({ status: 404, json: { error: "Not found" } });
  });
  await page.goto(`/chantiers?projectId=${project.id}`);
  return { sent, section: page.getByRole("region", { name: /^Documents du chantier/ }) };
}

const pdf = (name: string) => ({ name, mimeType: "application/pdf", buffer: Buffer.from("%PDF-1.4\n%%EOF") });

test("the owner sees a quote stored earlier, adds several files at once and takes one off the project", async ({ page }) => {
  page.on("dialog", (dialog) => dialog.accept());
  const { sent, section } = await mockProject(page, true);
  await expect(section.getByRole("heading")).toHaveText("Documents du chantier (1)");
  await expect(section.getByRole("link", { name: quote.filename })).toHaveAttribute("href", `/api/documents/${quote.id}`);
  await expect(section.getByText("Ajouté le 26/07/2026 par Propriétaire fictif")).toBeVisible();

  await section.getByLabel("Fichiers à ajouter (un ou plusieurs)").setInputFiles([pdf("plan-fictif.pdf"), pdf("refuse.exe.pdf"), pdf("photo-fictive.pdf")]);
  await section.getByRole("button", { name: "Ajouter au chantier" }).click();
  await expect(section.getByRole("status")).toContainText("plan-fictif.pdf ajouté au chantier.");
  await expect(section.getByRole("status")).toContainText("photo-fictive.pdf ajouté au chantier.");
  await expect(section.getByRole("alert")).toHaveText("refuse.exe.pdf : Type de fichier refusé.");
  await expect(section.getByRole("heading")).toHaveText("Documents du chantier (3)");
  expect(sent.map((request) => request.filename)).toEqual(["plan-fictif.pdf", "refuse.exe.pdf", "photo-fictive.pdf"]);

  await section.getByRole("button", { name: `Retirer ${quote.filename} du chantier` }).click();
  await expect(section.getByRole("status")).toHaveText(`${quote.filename} retiré du chantier.`);
  await expect(section.getByRole("link", { name: quote.filename })).toHaveCount(0);
  expect(sent.at(-1)).toEqual({ method: "DELETE", path: `/api/documents/${quote.id}/project`, body: { workspaceId: "workspace-test", projectId: "project-test" } });
});

test("a guest opens the project documents but can neither add nor remove one", async ({ page }) => {
  const { section } = await mockProject(page, false);
  await expect(section.getByRole("link", { name: quote.filename })).toBeVisible();
  await expect(section.getByLabel("Fichiers à ajouter (un ou plusieurs)")).toHaveCount(0);
  await expect(section.getByRole("button")).toHaveCount(0);
});
