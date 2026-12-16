import { createHash } from "node:crypto";
import { createRequire } from "node:module";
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

let sharp;
let createCanvas;
try {
  ({ createCanvas } = createRequire(path.join(webDir, "package.json"))("@napi-rs/canvas"));
  sharp = createRequire(path.join(webDir, "package.json"))("sharp");
} catch {
  throw new Error("PDF review dependencies are unavailable. Install the web dependencies before running pdf-review.");
}

const pdfjsRoot = path.join(webDir, "node_modules/pdfjs-dist");
const pdfjsModule = path.join(pdfjsRoot, "legacy/build/pdf.mjs");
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
  title: "Revue visuelle fictive du mandat ".padEnd(196, "W") + " FIN",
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
  }, {
    partyRole: "mandataire",
    signerEmail: "alex.demo@example.invalid",
    signerName: "Alex Démonstration",
    consentText: "Je confirme avoir lu les conditions du mandat et consens à son enregistrement.",
    signedAt: "2026-12-05T12:06:00.000Z",
    signatureImageDocumentId: null,
  }],
};

const mandateSourcePath = path.join(webDir, "src/server/mandate-pdf.ts");
const mandateSource = await readFile(mandateSourcePath, "utf8");
const signatureHelperPath = path.join(webDir, "src/server/mandate-pdf-review-signature.ts");
const reviewHelper = `import sharp from "sharp";\nexport async function normalizeSignatureImageToPng(bytes: Uint8Array) { return new Uint8Array(await sharp(bytes).png().toBuffer()); }\n`;
await writeFile(signatureHelperPath, reviewHelper, "utf8");
const executableMandateSource = mandateSource.replace(/^import\s+["']server-only["'];\r?\n/u, "")
  .replace('"@/server/mandate-signature-image"', JSON.stringify(pathToFileURL(signatureHelperPath).href));
if (executableMandateSource === mandateSource) {
  throw new Error('Expected the server-only marker in the mandate PDF module.');
}
// Next.js consumes this marker at build time; it has no runtime behavior.
// Node's type stripping works for files, not data URLs, so keep a transparent
// temporary source copy alongside the review artifacts and import that file.
const executableSourcePath = path.join(webDir, "src/server/mandate-pdf-review.ts");
await writeFile(executableSourcePath, executableMandateSource, "utf8");
let renderMandatePdf;
try {
  ({ renderMandatePdf } = await import(pathToFileURL(executableSourcePath).href));
} finally {
  await unlink(executableSourcePath).catch(() => {});
  await unlink(signatureHelperPath).catch(() => {});
}
const signaturePng = await sharp(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="500" height="180"><rect width="500" height="180" fill="white"/><path d="M30 120 Q100 20 180 110 T330 85" fill="none" stroke="#183b2b" stroke-width="8" stroke-linecap="round"/></svg>')).png().toBuffer();
const signatureJpeg = await sharp(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="500" height="180"><rect width="500" height="180" fill="white"/><path d="M25 120 Q120 20 200 110 T350 80" fill="none" stroke="#274b38" stroke-width="8" stroke-linecap="round"/></svg>')).jpeg({ quality: 90 }).toBuffer();
input.signatures[0].signatureImageDocumentId = "00000000-0000-4000-8000-000000000001";
input.signatures[1].signatureImageDocumentId = "00000000-0000-4000-8000-000000000002";
const pdf = await renderMandatePdf(input, [
  { partyRole: "mandant", mediaType: "image/png", bytes: signaturePng },
  { partyRole: "mandataire", mediaType: "image/jpeg", bytes: signatureJpeg },
]);
const pdfPath = path.join(artifactDir, "mandat-fictif.pdf");
await writeFile(pdfPath, pdf);
const legacyInput = structuredClone(input);
legacyInput.mandateData.version = 1;
legacyInput.signatures = [legacyInput.signatures[0]];
const signatureWebp = await sharp(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="500" height="180"><rect width="500" height="180" fill="white"/><path d="M30 120 Q100 20 180 110 T330 85" fill="none" stroke="#183b2b" stroke-width="8" stroke-linecap="round"/></svg>')).webp({ quality: 90 }).toBuffer();
const legacyPdf = await renderMandatePdf(legacyInput, [{ partyRole: "mandant", mediaType: "image/webp", bytes: signatureWebp }]);
const legacyPdfPath = path.join(artifactDir, "mandat-legacy-fictif.pdf");
await writeFile(legacyPdfPath, legacyPdf);

try {
  const pdfjs = await import(pathToFileURL(pdfjsModule).href);
  const pdfDocument = await pdfjs.getDocument({ data: new Uint8Array(pdf), verbosity: 0 }).promise;
  const pages = [];
  for (let pageNumber = 1; pageNumber <= pdfDocument.numPages; pageNumber += 1) {
    const pdfPage = await pdfDocument.getPage(pageNumber);
    const viewport = pdfPage.getViewport({ scale: 1.6 });
    const canvas = createCanvas(Math.ceil(viewport.width), Math.ceil(viewport.height));
    await pdfPage.render({ canvasContext: canvas.getContext("2d"), viewport, canvas }).promise;
    const text = await pdfPage.getTextContent();
    const operators = await pdfPage.getOperatorList();
    const signatureImages = operators.fnArray.filter((operator) => operator === pdfjs.OPS.paintImageXObject).length;
    const sheet = pdfPage.getViewport({ scale: 1 });
    if (Math.abs(sheet.width - 595) > 1 || Math.abs(sheet.height - 842) > 1) {
      throw new Error(`Page ${pageNumber} is not A4 portrait.`);
    }
    for (const item of text.items) {
      if (!item.str?.trim()) continue;
      const [x, y] = sheet.convertToViewportPoint(item.transform[4], item.transform[5]);
      if (x < 20 || x + item.width > sheet.width - 20 || y - item.height < 20 || y > sheet.height - 20) {
        throw new Error(`Page ${pageNumber}: text outside print margins at ${x},${y}, width ${item.width}: ${item.str.slice(0, 40)}`);
      }
    }
    pages.push({ number: pageNumber, signatureImages, png: canvas.toBuffer("image/png"), text: text.items.map((item) => item.str).join(" ") });
  }
  const result = { pageCount: pdfDocument.numPages, pages };

  const extracted = result.pages.map((page) => `--- Page ${page.number} ---\n${page.text}`).join("\n\n");
  const normalized = extracted.normalize("NFC");
  const required = ["Atelier Démonstration SARL", "00000000000000", "Camille Exemple", "Alex Démonstration", "Rénovation fictive", "Le mandataire est autorisé à acheter", "Je confirme avoir lu les conditions du mandat", "camille.exemple@example.invalid", "alex.demo@example.invalid", "2847,50 EUR", "Empreinte SHA-256", contentSha256];
  const missing = required.filter((value) => !normalized.includes(value.normalize("NFC")));
  const unwanted = ["mandat-debours-v", "Modèle :", "instantané", "brouillon au moment de sa création", "Créé le"];
  if (result.pageCount < 2) throw new Error(`Expected pagination across at least 2 pages; PDF.js found ${result.pageCount}.`);
  if (missing.length) throw new Error(`PDF text check failed; missing required content: ${missing.join(", ")}`);
  if (result.pages.reduce((total, page) => total + page.signatureImages, 0) !== 2) throw new Error("PDF.js did not find both signature images in the signature blocks.");
  const legacyDocument = await pdfjs.getDocument({ data: new Uint8Array(legacyPdf), verbosity: 0 }).promise;
  let legacyImageCount = 0;
  let legacyText = "";
  for (let pageNumber = 1; pageNumber <= legacyDocument.numPages; pageNumber += 1) {
    const page = await legacyDocument.getPage(pageNumber);
    const sheet = page.getViewport({ scale: 1 });
    if (Math.abs(sheet.width - 612) > 1 || Math.abs(sheet.height - 792) > 1) throw new Error("Legacy mandate page size changed.");
    const operators = await page.getOperatorList();
    legacyImageCount += operators.fnArray.filter((operator) => operator === pdfjs.OPS.paintImageXObject).length;
    legacyText += (await page.getTextContent()).items.map((item) => item.str).join(" ");
    const viewport = page.getViewport({ scale: 1.6 });
    const canvas = createCanvas(Math.ceil(viewport.width), Math.ceil(viewport.height));
    await page.render({ canvasContext: canvas.getContext("2d"), viewport, canvas }).promise;
    await writeFile(path.join(artifactDir, `legacy-page-${String(pageNumber).padStart(2, "0")}.png`), canvas.toBuffer("image/png"));
  }
  if (legacyImageCount !== 1) throw new Error("PDF.js did not find the WebP signature normalized into the legacy signature block.");
  if (legacyText.includes("__SIGNATURE_IMAGE_") || !legacyText.includes("Consentement :")
    || !legacyText.includes("Je confirme avoir lu les conditions du mandat")
    || !legacyText.includes(contentSha256)
    || !legacyText.includes("Le mandataire est autorisé à acheter")) {
    throw new Error("Legacy signed text, clauses, or content fingerprint changed.");
  }
  const legacyNormalized = legacyText.normalize("NFC");
  const leaked = unwanted.filter((value) => normalized.includes(value) || legacyNormalized.includes(value));
  if (leaked.length) throw new Error(`Internal template or draft labels leaked into the user PDF: ${leaked.join(", ")}`);
  if (contentSha256.length !== 64) throw new Error("Fixture SHA-256 did not contain 64 hexadecimal characters.");

  for (const page of result.pages) {
    if (!page.text.includes(`Page ${page.number} / ${result.pageCount}`)) throw new Error(`Invalid footer on page ${page.number}`);
    if (page.number === 1 && !page.text.replace(/\s/g, "").includes(input.title.replace(/\s/g, ""))) throw new Error("Incomplete mandate title on first page.");
    await writeFile(path.join(artifactDir, `page-${String(page.number).padStart(2, "0")}.png`), page.png);
  }
  await writeFile(path.join(artifactDir, "extracted-text.txt"), extracted, "utf8");
  const summary = {
    pageCount: result.pageCount,
    checkedContent: required,
    fixture: "fully fictitious; no database, API, or personal/tax data used",
    pdf: pdfPath,
    legacyPdf: legacyPdfPath,
    pngs: result.pages.map((page) => path.join(artifactDir, `page-${String(page.number).padStart(2, "0")}.png`)),
  };
  await writeFile(path.join(artifactDir, "review.json"), `${JSON.stringify(summary, null, 2)}\n`, "utf8");
  console.log(`PDF review passed: ${result.pageCount} pages; required fields and pagination confirmed.`);
  console.log(`Artifacts: ${artifactDir}`);
} finally {
  await unlink(executableSourcePath).catch(() => {});
  await unlink(signatureHelperPath).catch(() => {});
}
