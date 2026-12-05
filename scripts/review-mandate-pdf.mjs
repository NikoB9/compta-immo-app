import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import { createServer } from "node:http";
import { mkdir, readFile, unlink, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const webDir = path.resolve(scriptDir, "../web");
const runId = process.argv[2];
if (!/^[0-9a-f]{32}$/.test(runId ?? "")) throw new Error("Usage: node --experimental-strip-types scripts/review-mandate-pdf.mjs <32-character-run-id>");
if (!process.allowedNodeEnvironmentFlags.has("--experimental-strip-types")) {
  throw new Error("This Node version does not support --experimental-strip-types; use the configured Node 24.15.0.");
}

let chromium;
try {
  ({ chromium } = createRequire(path.join(webDir, "package.json"))("@playwright/test"));
} catch {
  throw new Error("Playwright is unavailable. Install the web dependencies before running pdf-review.");
}

const pdfjsRoot = path.join(webDir, "node_modules/pdfjs-dist");
const pdfjsModule = path.join(pdfjsRoot, "build/pdf.mjs");
try {
  await readFile(pdfjsModule);
} catch {
  throw new Error("PDF.js is unavailable in web/node_modules/pdfjs-dist; install the web dependencies before running pdf-review.");
}

const artifactDir = path.join(process.env.TEMP ?? process.env.TMP ?? ".", "compta-immo-web", `pdf-review-${runId}`);
try {
  await mkdir(artifactDir, { recursive: false });
} catch (error) {
  if (error?.code === "EEXIST") throw new Error(`Review artifact folder already exists: ${artifactDir}`);
  throw error;
}

const longTerms = [
  "Le mandataire est autorisé à acheter, au nom et pour le compte du mandant, uniquement les matériaux énumérés dans le présent document. Chaque dépense doit être justifiée par une facture conservée avec les pièces du chantier. Le mandataire transmet les justificatifs au mandant dès que possible et signale tout écart avant de poursuivre les achats.",
  "Le plafond indiqué comprend les taxes et frais directement liés aux achats autorisés. Toute dépense supplémentaire requiert un accord écrit préalable du mandant. Les matériaux non utilisés restent la propriété du mandant et sont remis à sa disposition à la fin du chantier. Les parties conviennent de vérifier ensemble les quantités, la qualité et l'état des produits livrés.",
  "Le présent mandat prend effet à la date indiquée et expire à la date de fin. Il ne couvre ni la réalisation des travaux ni les achats absents de la liste autorisée. En cas d'indisponibilité d'un produit, le mandataire sollicite une validation écrite avant de choisir un équivalent. Les échanges et justificatifs sont conservés avec le dossier du projet.",
  "Les parties reconnaissent avoir lu les conditions, compris la limite financière et vérifié les coordonnées figurant ci-dessous. Le document restitue les informations enregistrées lors de sa création. La signature électronique simple matérialise le consentement exprimé dans l'application, sans prétendre à une certification de signature qualifiée.",
].join("\n\n");

const mandateData = {
  version: 2,
  parties: {
    mandant: {
      name: "Camille Exemple",
      email: "camille.exemple@example.invalid",
      address: "12 rue des Tilleuls, 00000 Ville-Fictive, France",
      partyStatus: "professional",
      companyName: "Atelier Démonstration SARL",
      siret: "00000000000000",
    },
    mandataire: {
      name: "Alex Démonstration",
      email: "alex.demo@example.invalid",
      address: "8 avenue des Érables, 00000 Ville-Fictive, France",
      partyStatus: "individual",
    },
  },
  project: {
      purpose: "Rénovation fictive de la cuisine et remise en état des murs, avec préparation soignée des supports et finitions durables.",
    address: "12 rue des Tilleuls, appartement 4, 00000 Ville-Fictive, France",
  },
  amountLimitCents: 284750,
  authorizedMaterials: [
    "Peinture intérieure mate, teinte blanc cassé, 10 litres",
    "Enduit de rebouchage et de lissage, sacs de 5 kg, quantité adaptée aux reprises",
    "Sous-couche d'accrochage à faible émission, 5 litres",
    "Rouleaux, pinceaux, bacs, ruban de masquage et bâches de protection réutilisables",
    "Visserie inoxydable et petites fournitures nécessaires à la pose des éléments prévus",
    "Joints de finition compatibles avec les matériaux et les prescriptions du fabricant",
  ],
  terms: longTerms,
  effectiveOn: "2026-12-01",
  expiresOn: "2027-03-31",
};
const contentSha256 = createHash("sha256").update(JSON.stringify(mandateData)).digest("hex");
const input = {
  title: "Revue visuelle fictive du mandat",
  createdAt: "2026-12-05T12:00:00.000Z",
  contentSha256,
  mandateData,
  signatures: [{
    partyRole: "mandant",
    signerEmail: "camille.exemple@example.invalid",
    signerName: "Camille Exemple",
    consentText: "Je confirme avoir lu les conditions du mandat et consens à son enregistrement.",
    signedAt: "2026-12-05T12:05:00.000Z",
    signatureImageDocumentId: null,
  }],
};

const mandateSourcePath = path.join(webDir, "src/server/mandate-pdf.ts");
const mandateSource = await readFile(mandateSourcePath, "utf8");
const executableMandateSource = mandateSource.replace(/^import\s+["']server-only["'];\r?\n/u, "");
if (executableMandateSource === mandateSource) {
  throw new Error('Expected the server-only marker in the mandate PDF module.');
}
// Next.js consumes this marker at build time; it has no runtime behavior.
// Node's type stripping works for files, not data URLs, so keep a transparent
// temporary source copy alongside the review artifacts and import that file.
const executableSourcePath = path.join(artifactDir, "mandate-pdf-review.ts");
await writeFile(executableSourcePath, executableMandateSource, "utf8");
const { renderMandatePdf } = await import(pathToFileURL(executableSourcePath).href);
await unlink(executableSourcePath);
const pdf = renderMandatePdf(input);
const pdfPath = path.join(artifactDir, "mandat-fictif.pdf");
await writeFile(pdfPath, pdf);

let browser;
let server;
try {
  try {
    browser = await chromium.launch({ headless: true });
  } catch (error) {
    throw new Error(`Chromium is unavailable for Playwright. Install the browser matching the project Playwright version. ${error.message}`);
  }

  server = createServer(async (request, response) => {
    try {
      const requestPath = new URL(request.url ?? "/", "http://127.0.0.1").pathname;
      if (requestPath === "/") {
        response.writeHead(200, { "content-type": "text/html; charset=utf-8" });
        response.end("<!doctype html><meta charset=utf-8><title>Local mandate PDF review</title><body>Local PDF review</body>");
        return;
      }
      const target = requestPath === "/mandat-fictif.pdf"
        ? pdfPath
        : requestPath.startsWith("/pdfjs/")
          ? path.resolve(pdfjsRoot, `.${requestPath.slice("/pdfjs".length)}`)
          : null;
      if (!target || (target !== pdfPath && !target.startsWith(`${pdfjsRoot}${path.sep}`))) {
        response.writeHead(404).end("Not found");
        return;
      }
      const body = await readFile(target);
      const type = target.endsWith(".mjs") ? "text/javascript" : target.endsWith(".wasm") ? "application/wasm" : "application/octet-stream";
      response.writeHead(200, { "content-type": type });
      response.end(body);
    } catch (error) {
      response.writeHead(500).end(error.message);
    }
  });
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const address = server.address();
  const page = await browser.newPage();
  await page.goto(`http://127.0.0.1:${address.port}/`);
  const result = await page.evaluate(async () => {
    const pdfjs = await import("/pdfjs/build/pdf.mjs");
    pdfjs.GlobalWorkerOptions.workerSrc = "/pdfjs/build/pdf.worker.mjs";
    const response = await fetch("/mandat-fictif.pdf");
    const bytes = new Uint8Array(await response.arrayBuffer());
    const pdfDocument = await pdfjs.getDocument({ data: bytes }).promise;
    const pages = [];
    for (let pageNumber = 1; pageNumber <= pdfDocument.numPages; pageNumber += 1) {
      const pdfPage = await pdfDocument.getPage(pageNumber);
      const viewport = pdfPage.getViewport({ scale: 1.6 });
      const canvas = document.createElement("canvas");
      canvas.width = Math.ceil(viewport.width);
      canvas.height = Math.ceil(viewport.height);
      const context = canvas.getContext("2d");
      await pdfPage.render({ canvasContext: context, viewport }).promise;
      const text = await pdfPage.getTextContent();
      pages.push({
        number: pageNumber,
        png: canvas.toDataURL("image/png").slice("data:image/png;base64,".length),
        text: text.items.map((item) => item.str).join(" "),
      });
    }
    return { pageCount: pdfDocument.numPages, pages };
  });

  const extracted = result.pages.map((page) => `--- Page ${page.number} ---\n${page.text}`).join("\n\n");
  const normalized = extracted.normalize("NFC");
  const required = ["Atelier Démonstration SARL", "00000000000000", "Camille Exemple", "Alex Démonstration", "Rénovation fictive", "camille.exemple@example.invalid", "alex.demo@example.invalid", "2847,50 EUR", "Empreinte SHA-256", contentSha256, "En attente de signature."];
  const missing = required.filter((value) => !normalized.includes(value.normalize("NFC")));
  if (result.pageCount < 2) throw new Error(`Expected pagination across at least 2 pages; PDF.js found ${result.pageCount}.`);
  if (missing.length) throw new Error(`PDF text check failed; missing required content: ${missing.join(", ")}`);
  if (contentSha256.length !== 64) throw new Error("Fixture SHA-256 did not contain 64 hexadecimal characters.");

  for (const page of result.pages) {
    await writeFile(path.join(artifactDir, `page-${String(page.number).padStart(2, "0")}.png`), Buffer.from(page.png, "base64"));
  }
  await writeFile(path.join(artifactDir, "extracted-text.txt"), extracted, "utf8");
  const summary = {
    pageCount: result.pageCount,
    checkedContent: required,
    fixture: "fully fictitious; no database, API, or personal/tax data used",
    pdf: pdfPath,
    pngs: result.pages.map((page) => path.join(artifactDir, `page-${String(page.number).padStart(2, "0")}.png`)),
  };
  await writeFile(path.join(artifactDir, "review.json"), `${JSON.stringify(summary, null, 2)}\n`, "utf8");
  console.log(`PDF review passed: ${result.pageCount} pages; required fields and pagination confirmed.`);
  console.log(`Artifacts: ${artifactDir}`);
} finally {
  if (server) await new Promise((resolve) => server.close(resolve));
  if (browser) await browser.close();
}
