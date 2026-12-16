import { expect, test } from "@playwright/test";

test("an owner can add, preview, replace, and remove their personal signature image", async ({ page }) => {
  let signatureAvailable = false;
  let signatureVersion = 0;
  const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/l2cAAAAASUVORK5CYII=", "base64");
  await page.route("**/api/profile**", async (route) => {
    const request = route.request();
    const { pathname } = new URL(request.url());
    if (pathname === "/api/profile" && request.method() === "GET") return route.fulfill({ json: {
      displayName: "Propriétaire fictif", email: "owner@example.invalid", addressLine1: null, addressLine2: null,
      postalCode: null, locality: null, countryCode: "FR", partyStatus: "individual", companyName: null, siret: null,
      signatureImageAvailable: signatureAvailable, signatureImageUpdatedAt: signatureAvailable ? `2026-12-16T12:00:0${signatureVersion}.000Z` : null,
    } });
    if (pathname === "/api/profile/signature" && request.method() === "PUT") {
      signatureAvailable = true;
      signatureVersion += 1;
      return route.fulfill({ json: { available: true, updatedAt: `2026-12-16T12:00:0${signatureVersion}.000Z` } });
    }
    if (pathname === "/api/profile/signature" && request.method() === "GET") {
      if (!signatureAvailable) return route.fulfill({ status: 404, body: "Not found" });
      return route.fulfill({ status: 200, contentType: "image/png", body: png, headers: { "Cache-Control": "private, no-store" } });
    }
    if (pathname === "/api/profile/signature" && request.method() === "DELETE") {
      signatureAvailable = false;
      return route.fulfill({ json: { available: false } });
    }
    return route.fulfill({ status: 404, json: { error: "Not found" } });
  });

  await page.goto("/profil");
  const signature = page.getByRole("region", { name: "Image personnelle de signature" });
  await signature.getByLabel("Ajouter une image").setInputFiles({
    name: "signature.png", mimeType: "image/png", buffer: png,
  });
  await signature.getByRole("button", { name: "Enregistrer l’image" }).click();
  await expect(signature.getByRole("status")).toContainText("choisissez au moment de signer");
  const preview = signature.getByRole("img", { name: "Aperçu de votre image personnelle de signature" });
  await expect(preview).toBeVisible();
  await expect.poll(() => preview.evaluate((image) => (image as HTMLImageElement).naturalWidth)).toBe(1);
  await expect(preview).toHaveAttribute("src", /\/api\/profile\/signature\?v=/);

  await signature.getByLabel("Remplacer l’image").setInputFiles({
    name: "signature-remplacement.png", mimeType: "image/png", buffer: png,
  });
  await signature.getByRole("button", { name: "Enregistrer la nouvelle image" }).click();
  await expect(signature.getByRole("status")).toContainText("choisissez au moment de signer");
  await expect(preview).toBeVisible();

  await signature.getByRole("button", { name: "Supprimer l’image du profil" }).click();
  await expect(preview).toHaveCount(0);
  await expect(signature.getByRole("status")).toContainText("Les copies déjà jointes à des mandats signés sont conservées");
  await expect(signature.getByLabel("Ajouter une image")).toBeVisible();
});
