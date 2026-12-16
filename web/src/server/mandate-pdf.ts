import "server-only";

import { createHash } from "node:crypto";
import { PDFDocument } from "pdf-lib";
import { normalizeSignatureImageToPng, type SignatureImageMediaType } from "@/server/mandate-signature-image";

export const MANDATE_TEMPLATE_VERSION = "mandat-debours-v1.4";
export function mandateTemplateVersion(data: MandatePdfData["mandateData"]) {
  return data.version === 1 ? "mandat-debours-v1.0" : MANDATE_TEMPLATE_VERSION;
}

export type MandatePdfData = {
  title: string;
  createdAt: string;
  contentSha256: string;
  mandateData: {
    version: 1 | 2;
    parties: Record<"mandant" | "mandataire", {
      name: string; email: string; address: string; partyStatus?: "individual" | "professional";
      companyName?: string | null; siret?: string | null;
    }>;
    project: { purpose: string; address: string };
    amountLimitCents: number;
    authorizedMaterials: string[];
    terms: string;
    effectiveOn: string;
    expiresOn: string;
  };
  signatures: Array<{
    partyRole: "mandant" | "mandataire";
    signerEmail: string;
    signerName: string;
    consentText: string;
    signedAt: string;
    signatureImageDocumentId: string | null;
  }>;
};

const LINES_PER_PAGE = 48;

export function mandateDataSha256(value: unknown) {
  return createHash("sha256").update(stableStringify(value)).digest("hex");
}

export type SignatureVisual = { partyRole: "mandant" | "mandataire"; mediaType: SignatureImageMediaType; bytes: Uint8Array };
type SignatureImageSlot = { partyRole: "mandant" | "mandataire"; pageIndex: number; x: number; top: number; width: number; height: number };

export async function renderMandatePdf(mandate: MandatePdfData, signatureVisuals: SignatureVisual[] = []) {
  const withSlots = mandate.mandateData.version === 1 ? renderLegacyMandatePdf(mandate) : renderStructuredMandatePdf(mandate);
  const imagesByRole = new Map(signatureVisuals.map((image) => [image.partyRole, image]));
  const expectedRoles = mandate.signatures.filter((signature) => signature.signatureImageDocumentId).map((signature) => signature.partyRole);
  if (expectedRoles.some((role) => !imagesByRole.has(role)) || signatureVisuals.length !== expectedRoles.length) {
    throw new Error("Le PDF ne peut pas intégrer toutes les signatures visuelles du mandat.");
  }
  if (!signatureVisuals.length) return new Uint8Array(withSlots.pdf);
  const pdf = await PDFDocument.load(withSlots.pdf);
  for (const slot of withSlots.slots) {
    const visual = imagesByRole.get(slot.partyRole);
    if (!visual) continue;
    const png = await normalizeSignatureImageToPng(visual.bytes, visual.mediaType);
    const image = await pdf.embedPng(png);
    const scale = Math.min(slot.width / image.width, slot.height / image.height);
    const width = image.width * scale;
    const height = image.height * scale;
    const page = pdf.getPage(slot.pageIndex);
    page.drawImage(image, { x: slot.x + (slot.width - width) / 2, y: page.getHeight() - slot.top - slot.height + (slot.height - height) / 2, width, height });
  }
  return pdf.save();
}

function renderLegacyMandatePdf(mandate: MandatePdfData) {
  const data = mandate.mandateData;
  const lines = [
    "MANDAT SPÉCIAL DE DÉBOURS",
    `Modèle : ${mandateTemplateVersion(data)}`,
    `Document : ${mandate.title}`,
    `Créé le : ${mandate.createdAt}`,
    "",
    "MANDANT",
    `Nom : ${data.parties.mandant.name}`,
    `E-mail : ${data.parties.mandant.email}`,
    `Adresse : ${data.parties.mandant.address}`,
    ...partyProfessionalLines(data.parties.mandant),
    "",
    "MANDATAIRE",
    `Nom : ${data.parties.mandataire.name}`,
    `E-mail : ${data.parties.mandataire.email}`,
    `Adresse : ${data.parties.mandataire.address}`,
    ...partyProfessionalLines(data.parties.mandataire),
    "",
    "CHANTIER ET AUTORISATION",
    `Adresse du chantier : ${data.project.address}`,
    `Objet : ${data.project.purpose}`,
    `Plafond maximal TTC : ${formatCents(data.amountLimitCents)}`,
    `Période : du ${data.effectiveOn} au ${data.expiresOn}`,
    "Achats et matériaux autorisés :",
    ...(data.authorizedMaterials.length ? data.authorizedMaterials.map((item) => `- ${item}`) : ["- Aucun poste precise"]),
    "",
    "CONDITIONS DU MANDAT",
    ...data.terms.split(/\r?\n/),
    "",
    "SIGNATURES ENREGISTRÉES",
  ];

  for (const role of ["mandant", "mandataire"] as const) {
    const signature = mandate.signatures.find((item) => item.partyRole === role);
    lines.push(role === "mandant" ? "Mandant :" : "Mandataire :");
    if (!signature) {
      lines.push("En attente de signature.", "");
      continue;
    }
    lines.push(
      `Nom saisi : ${signature.signerName}`,
      `Compte authentifié : ${signature.signerEmail}`,
      `Date et heure UTC : ${new Date(signature.signedAt).toISOString()}`,
      `Consentement : ${signature.consentText}`,
      ...(signature.signatureImageDocumentId ? [`__SIGNATURE_IMAGE_${role}__`, "", "", "", "", ""] : []),
      "",
    );
  }
  lines.push(
    `Empreinte SHA-256 du contenu du mandat : ${mandate.contentSha256}`,
    "Cette empreinte identifie le contenu structure du mandat signe.",
    "Ce document retranscrit les informations enregistrées dans l'application. Il ne certifie pas un niveau de signature qualifié.",
  );

  const wrapped = lines.flatMap(wrapLine);
  for (let index = 0; index < wrapped.length; index += 1) {
    if (!wrapped[index].startsWith("__SIGNATURE_IMAGE_")) continue;
    const remaining = LINES_PER_PAGE - (index % LINES_PER_PAGE);
    if (remaining < 7) wrapped.splice(index, 0, ...Array.from({ length: remaining }, () => ""));
  }
  const slots: SignatureImageSlot[] = [];
  for (const role of ["mandant", "mandataire"] as const) {
    const signature = mandate.signatures.find((item) => item.partyRole === role);
    if (!signature?.signatureImageDocumentId) continue;
    const marker = `__SIGNATURE_IMAGE_${role}__`;
    const lineIndex = wrapped.indexOf(marker);
    if (lineIndex < 0) continue;
    slots.push({ partyRole: role, pageIndex: Math.floor(lineIndex / LINES_PER_PAGE), x: 54, top: 36 + (lineIndex % LINES_PER_PAGE) * 14, width: 500, height: 58 });
  }
  const pages: string[][] = [];
  for (let index = 0; index < wrapped.length; index += LINES_PER_PAGE) pages.push(wrapped.slice(index, index + LINES_PER_PAGE));
  return { pdf: makePdf(pages.length ? pages : [[]]), slots };
}

type PdfPage = { commands: string[] };
type PdfTextStyle = { font?: "F1" | "F2"; size?: number; color?: [number, number, number]; indent?: number; width?: number; align?: "left" | "right" };

const A4_WIDTH = 595;
const A4_HEIGHT = 842;
const PAGE_LEFT = 42;
const CONTENT_WIDTH = A4_WIDTH - PAGE_LEFT * 2;

function renderStructuredMandatePdf(mandate: MandatePdfData) {
  const data = mandate.mandateData;
  const pages: PdfPage[] = [];
  const title = mandate.title.replace(/\s+/gu, " ").trim();
  let page: PdfPage = { commands: [] };
  let cursor = 0;
  const slots: SignatureImageSlot[] = [];

  function newPage(first = false) {
    page = { commands: [] };
    pages.push(page);
    if (first) {
      const heading = `${title} · ${mandateTemplateVersion(data)}`;
      const lines = wrapTextToWidth(heading, 8, CONTENT_WIDTH, (line, size) => line.length * size * 1.02);
      const extraHeight = (lines.length - 1) * 12;
      drawText(page, PAGE_LEFT, 54, "MANDAT SPÉCIAL DE DÉBOURS", { font: "F2", size: 18, color: [0.08, 0.08, 0.08] });
      drawText(page, PAGE_LEFT, 72, "Autorisation d’achats au nom et pour le compte du mandant", { size: 9, color: [0.40, 0.40, 0.40] });
      lines.forEach((line, index) => {
        drawText(page, PAGE_LEFT, 88 + 12 * index, line, { size: 8, color: [0.42, 0.42, 0.42] });
      });
      drawLine(page, PAGE_LEFT, 102 + extraHeight, CONTENT_WIDTH, [0.78, 0.78, 0.78]);
      cursor = 116 + extraHeight;
    } else {
      drawText(page, PAGE_LEFT, 39, "MANDAT SPÉCIAL DE DÉBOURS", { font: "F2", size: 8.5, color: [0.12, 0.12, 0.12] });
      const shortTitle = title.length > 40 ? `${title.slice(0, 39)}…` : title;
      drawText(page, PAGE_LEFT + 170, 39, shortTitle, { size: 8, color: [0.38, 0.43, 0.39] });
      drawLine(page, PAGE_LEFT, 52, CONTENT_WIDTH, [0.79, 0.83, 0.79]);
      cursor = 76;
    }
  }

  function ensureRoom(height: number) {
    if (cursor + height > 780) newPage();
  }

  function addSection(title: string) {
    ensureRoom(100);
    drawText(page, PAGE_LEFT, cursor + 10, title.toLocaleUpperCase("fr-FR"), { font: "F2", size: 8.5, color: [0.26, 0.26, 0.26] });
    drawLine(page, PAGE_LEFT, cursor + 16, CONTENT_WIDTH, [0.82, 0.82, 0.82]);
    cursor += 25;
  }

  function addParagraph(text: string, style: PdfTextStyle = {}) {
    const size = style.size ?? 9.5;
    const lineHeight = size * 1.48;
    const indent = style.indent ?? 0;
    const lines = wrapTextToWidth(text, size, style.width ?? (CONTENT_WIDTH - indent));
    for (const line of lines) {
      ensureRoom(lineHeight + 1);
      drawText(page, PAGE_LEFT + indent, cursor + size, line, { font: style.font, size, color: style.color, width: style.width });
      cursor += lineHeight;
    }
    cursor += 3;
  }

  function addParties() {
    const columnWidth = (CONTENT_WIDTH - 26) / 2;
    const cards = (["mandant", "mandataire"] as const).map((role) => {
      const party = data.parties[role];
      const details = [
      `Nom : ${party.name}`,
      ...(party.partyStatus === "professional" ? [`Raison sociale : ${party.companyName ?? ""}`, `SIRET : ${party.siret ?? ""}`] : []),
      `E-mail : ${party.email}`,
      `Adresse : ${party.address}`,
      ];
      return { role, lines: details.flatMap((line) => wrapTextToWidth(line, 8.5, columnWidth - 20)) };
    });
    const cardHeight = 40 + Math.max(...cards.map((card) => card.lines.length)) * 12;
    ensureRoom(cardHeight + 8);
    drawRect(page, PAGE_LEFT, cursor, CONTENT_WIDTH, cardHeight, [0.965, 0.965, 0.965]);
    cards.forEach((card, index) => {
      const left = PAGE_LEFT + 10 + index * (columnWidth + 26);
      drawText(page, left, cursor + 17, card.role.toLocaleUpperCase("fr-FR"), { font: "F2", size: 8, color: [0.30, 0.30, 0.30] });
      card.lines.forEach((line, row) => drawText(page, left, cursor + 33 + row * 12, line, { size: 8.5, color: [0.12, 0.12, 0.12] }));
    });
    cursor += cardHeight + 8;
  }

  function addSignature(role: "mandant" | "mandataire") {
    const signature = mandate.signatures.find((item) => item.partyRole === role);
    const rows = signature ? [
      `Nom saisi : ${signature.signerName}`,
      `Compte authentifié : ${signature.signerEmail}`,
      `Date et heure UTC : ${new Date(signature.signedAt).toISOString()}`,
      `Consentement : ${signature.consentText}`,
    ] : ["En attente de signature."];
    addParagraph(role === "mandant" ? "MANDANT" : "MANDATAIRE", { font: "F2", size: 8.5 });
    for (const row of rows) addParagraph(row, { size: 8.5 });
    if (signature?.signatureImageDocumentId) {
      ensureRoom(70);
      drawBorder(page, PAGE_LEFT, cursor, CONTENT_WIDTH, 62, [0.82, 0.83, 0.82]);
      slots.push({ partyRole: role, pageIndex: pages.length - 1, x: PAGE_LEFT + 5, top: cursor + 4, width: CONTENT_WIDTH - 10, height: 54 });
      cursor += 70;
    }
  }

  function addSignatures() {
    const columnWidth = (CONTENT_WIDTH - 26) / 2;
    const columns = (["mandant", "mandataire"] as const).map((role) => {
      const signature = mandate.signatures.find((item) => item.partyRole === role);
      const rows = signature ? [
        `Nom saisi : ${signature.signerName}`,
        `Compte authentifié : ${signature.signerEmail}`,
        `Date et heure UTC : ${new Date(signature.signedAt).toISOString()}`,
        `Consentement : ${signature.consentText}`,
      ] : ["En attente de signature."];
      return { role, signature, lines: rows.flatMap((line) => wrapTextToWidth(line, 8, columnWidth - 10)) };
    });
    const imageHeight = columns.some((column) => column.signature?.signatureImageDocumentId) ? 70 : 0;
    const height = 33 + Math.max(...columns.map((column) => column.lines.length)) * 11.5 + imageHeight;
    if (height > 650) {
      addSignature("mandant");
      addSignature("mandataire");
      return;
    }
    ensureRoom(height + 8);
    columns.forEach((column, index) => {
      const left = PAGE_LEFT + index * (columnWidth + 26);
      drawText(page, left, cursor + 14, column.role.toLocaleUpperCase("fr-FR"), { font: "F2", size: 8.5, color: [0.20, 0.20, 0.20] });
      column.lines.forEach((line, row) => drawText(page, left, cursor + 31 + row * 11.5, line, { size: 8, color: [0.20, 0.20, 0.20] }));
      if (column.signature?.signatureImageDocumentId) {
        const top = cursor + 31 + column.lines.length * 11.5 + 2;
        drawBorder(page, left, top, columnWidth - 10, 58, [0.82, 0.83, 0.82]);
        slots.push({ partyRole: column.role, pageIndex: pages.length - 1, x: left + 4, top: top + 3, width: columnWidth - 18, height: 52 });
      }
    });
    cursor += height + 8;
  }

  newPage(true);
  addParagraph(`Créé le ${formatDate(mandate.createdAt.slice(0, 10))}. Les informations ci-dessous sont l’instantané du brouillon au moment de sa création. Vérifiez les parties, le périmètre, le plafond et les conditions avant signature.`, { size: 9, color: [0.36, 0.41, 0.37] });

  addSection("Parties");
  addParties();

  addSection("Chantier et autorisation");
  addParagraph(`Adresse du chantier : ${data.project.address}`);
  addParagraph(`Objet des travaux : ${data.project.purpose}`);
  ensureRoom(35);
  drawRect(page, PAGE_LEFT, cursor, CONTENT_WIDTH, 29, [0.965, 0.965, 0.965]);
  drawText(page, PAGE_LEFT + 10, cursor + 19, `PLAFOND MAXIMAL TTC : ${formatCents(data.amountLimitCents)}`, { font: "F2", size: 10, color: [0.08, 0.08, 0.08] });
  cursor += 37;
  addParagraph(`Période de validité : du ${formatDate(data.effectiveOn)} au ${formatDate(data.expiresOn)}`);

  addSection("Achats et matériaux autorisés");
  for (const item of data.authorizedMaterials.length ? data.authorizedMaterials : ["Aucun poste précisé"]) {
    addParagraph(`•  ${item}`, { indent: 12, size: 9.5 });
  }

  addSection("Conditions du mandat");
  const paragraphs = data.terms.split(/\r?\n\s*\r?\n/).map((paragraph) => paragraph.trim()).filter(Boolean);
  for (const paragraph of paragraphs.length ? paragraphs : data.terms.split(/\r?\n/).map((line) => line.trim()).filter(Boolean)) {
    addParagraph(paragraph, { size: 9.2 });
  }

  addSection("Signatures enregistrées");
  addSignatures();

  addSection("Intégrité du document");
  addParagraph(`Empreinte SHA-256 du contenu du mandat : ${mandate.contentSha256}`, { size: 8.5 });
  addParagraph("Cette empreinte identifie les données canoniques du mandat, pas les octets du PDF. Ce document retranscrit les informations enregistrées dans l’application et ne certifie pas un niveau de signature qualifié.", { size: 8.5, color: [0.36, 0.41, 0.37] });

  pages.forEach((current, index) => {
    drawLine(current, PAGE_LEFT, 798, CONTENT_WIDTH, [0.82, 0.85, 0.81]);
    drawText(current, PAGE_LEFT, 818, "Compta Immo  ·  Document privé", { size: 8, color: [0.42, 0.47, 0.43] });
    drawText(current, PAGE_LEFT + CONTENT_WIDTH, 818, `Page ${index + 1} / ${pages.length}`, { size: 8, color: [0.42, 0.47, 0.43], width: CONTENT_WIDTH, align: "right" });
  });
  return { pdf: makeStyledPdf(pages), slots };
}

function makePdf(pages: string[][]) {
  const objects: Buffer[] = [];
  const pageIds = pages.map((_, index) => 4 + index * 2);
  objects[1] = Buffer.from("<< /Type /Catalog /Pages 2 0 R >>", "ascii");
  objects[2] = Buffer.from(`<< /Type /Pages /Kids [${pageIds.map((id) => `${id} 0 R`).join(" ")}] /Count ${pages.length} >>`, "ascii");
  objects[3] = Buffer.from("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>", "ascii");

  pages.forEach((page, index) => {
    const pageId = pageIds[index];
    const streamId = pageId + 1;
    const stream = Buffer.from(
      `BT\n/F1 10 Tf\n54 756 Td\n14 TL\n${page.map((line) => `<${line.startsWith("__SIGNATURE_IMAGE_") ? "" : toWinAnsiHex(line)}> Tj\nT*`).join("\n")}\nET\n`,
      "ascii",
    );
    objects[pageId] = Buffer.from(
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 3 0 R >> >> /Contents ${streamId} 0 R >>`,
      "ascii",
    );
    objects[streamId] = Buffer.concat([
      Buffer.from(`<< /Length ${stream.byteLength} >>\nstream\n`, "ascii"),
      stream,
      Buffer.from("endstream", "ascii"),
    ]);
  });

  const chunks: Buffer[] = [Buffer.from("%PDF-1.4\n", "ascii")];
  const offsets = [0];
  let byteOffset = chunks[0].byteLength;
  for (let id = 1; id < objects.length; id += 1) {
    offsets[id] = byteOffset;
    const object = Buffer.concat([
      Buffer.from(`${id} 0 obj\n`, "ascii"),
      objects[id],
      Buffer.from("\nendobj\n", "ascii"),
    ]);
    chunks.push(object);
    byteOffset += object.byteLength;
  }
  const xrefOffset = byteOffset;
  const xref = ["xref", `0 ${objects.length}`, "0000000000 65535 f "];
  for (let id = 1; id < objects.length; id += 1) xref.push(`${String(offsets[id]).padStart(10, "0")} 00000 n `);
  chunks.push(Buffer.from(`${xref.join("\n")}\ntrailer\n<< /Size ${objects.length} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`, "ascii"));
  return Buffer.concat(chunks);
}

function makeStyledPdf(pages: PdfPage[]) {
  const objects: Buffer[] = [];
  const pageIds = pages.map((_, index) => 5 + index * 2);
  objects[1] = Buffer.from("<< /Type /Catalog /Pages 2 0 R >>", "ascii");
  objects[2] = Buffer.from(`<< /Type /Pages /Kids [${pageIds.map((id) => `${id} 0 R`).join(" ")}] /Count ${pages.length} >>`, "ascii");
  objects[3] = Buffer.from("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>", "ascii");
  objects[4] = Buffer.from("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>", "ascii");

  pages.forEach((page, index) => {
    const pageId = pageIds[index];
    const streamId = pageId + 1;
    const stream = Buffer.from(page.commands.join("\n"), "ascii");
    objects[pageId] = Buffer.from(
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${A4_WIDTH} ${A4_HEIGHT}] /Resources << /Font << /F1 3 0 R /F2 4 0 R >> >> /Contents ${streamId} 0 R >>`,
      "ascii",
    );
    objects[streamId] = Buffer.concat([
      Buffer.from(`<< /Length ${stream.byteLength} >>\nstream\n`, "ascii"),
      stream,
      Buffer.from("\nendstream", "ascii"),
    ]);
  });

  const chunks: Buffer[] = [Buffer.from("%PDF-1.4\n", "ascii")];
  const offsets = [0];
  let byteOffset = chunks[0].byteLength;
  for (let id = 1; id < objects.length; id += 1) {
    offsets[id] = byteOffset;
    const object = Buffer.concat([
      Buffer.from(`${id} 0 obj\n`, "ascii"),
      objects[id],
      Buffer.from("\nendobj\n", "ascii"),
    ]);
    chunks.push(object);
    byteOffset += object.byteLength;
  }
  const xrefOffset = byteOffset;
  const xref = ["xref", `0 ${objects.length}`, "0000000000 65535 f "];
  for (let id = 1; id < objects.length; id += 1) xref.push(`${String(offsets[id]).padStart(10, "0")} 00000 n `);
  chunks.push(Buffer.from(`${xref.join("\n")}\ntrailer\n<< /Size ${objects.length} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`, "ascii"));
  return Buffer.concat(chunks);
}

function drawText(page: PdfPage, x: number, top: number, text: string, style: PdfTextStyle = {}) {
  const size = style.size ?? 10;
  const color = colorOperator(style.color ?? [0.12, 0.16, 0.13]);
  const width = style.width;
  const textWidth = estimateTextWidth(text, size);
  const left = style.align === "right" && width !== undefined ? x - Math.min(width, textWidth) : x;
  const y = A4_HEIGHT - top;
  page.commands.push(`BT /${style.font ?? "F1"} ${size} Tf ${color} rg 1 0 0 1 ${pdfNumber(left)} ${pdfNumber(y)} Tm <${toWinAnsiHex(text)}> Tj ET`);
}

function drawRect(page: PdfPage, x: number, top: number, width: number, height: number, color: [number, number, number]) {
  const bottom = A4_HEIGHT - top - height;
  page.commands.push(`q ${colorOperator(color)} rg ${pdfNumber(x)} ${pdfNumber(bottom)} ${pdfNumber(width)} ${pdfNumber(height)} re f Q`);
}

function drawBorder(page: PdfPage, x: number, top: number, width: number, height: number, color: [number, number, number]) {
  const bottom = A4_HEIGHT - top - height;
  page.commands.push(`q ${colorOperator(color)} RG 0.7 w ${pdfNumber(x)} ${pdfNumber(bottom)} ${pdfNumber(width)} ${pdfNumber(height)} re S Q`);
}

function drawLine(page: PdfPage, x: number, top: number, width: number, color: [number, number, number]) {
  const y = A4_HEIGHT - top;
  page.commands.push(`q ${colorOperator(color)} RG 0.6 w ${pdfNumber(x)} ${pdfNumber(y)} m ${pdfNumber(x + width)} ${pdfNumber(y)} l S Q`);
}

function wrapTextToWidth(value: string, fontSize: number, maxWidth: number, measure = estimateTextWidth) {
  const output: string[] = [];
  for (const paragraph of value.split(/\r?\n/)) {
    const words = paragraph.trim().split(/\s+/).filter(Boolean);
    if (!words.length) { output.push(""); continue; }
    let current = "";
    for (const word of words) {
      const candidate = current ? `${current} ${word}` : word;
      if (current && measure(candidate, fontSize) > maxWidth) {
        output.push(current);
        current = word;
      } else {
        current = candidate;
      }
      while (measure(current, fontSize) > maxWidth && current.length > 1) {
        let splitAt = current.length - 1;
        while (splitAt > 1 && measure(current.slice(0, splitAt), fontSize) > maxWidth) splitAt -= 1;
        output.push(current.slice(0, splitAt));
        current = current.slice(splitAt);
      }
    }
    if (current) output.push(current);
  }
  return output.length ? output : [""];
}

function estimateTextWidth(value: string, fontSize: number) {
  let units = 0;
  for (const character of value) {
    if ("ilI.,:;'!|".includes(character)) units += 0.25;
    else if ("MW@%&".includes(character)) units += 0.82;
    else if (character === " ") units += 0.27;
    else units += 0.51;
  }
  return units * fontSize;
}

function colorOperator(color: [number, number, number]) {
  return color.map(pdfNumber).join(" ");
}

function pdfNumber(value: number) {
  return Number(value.toFixed(3)).toString();
}

function formatDate(value: string) {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  return match ? `${match[3]}/${match[2]}/${match[1]}` : value;
}

function wrapLine(line: string) {
  const words = line.trim().split(/\s+/).filter(Boolean);
  if (!words.length) return [""];
  const output: string[] = [];
  let current = "";
  for (const word of words) {
    if (word.length > 92) {
      if (current) { output.push(current); current = ""; }
      for (let offset = 0; offset < word.length; offset += 92) output.push(word.slice(offset, offset + 92));
      continue;
    }
    if (current && `${current} ${word}`.length > 92) { output.push(current); current = word; }
    else current = current ? `${current} ${word}` : word;
  }
  if (current) output.push(current);
  return output;
}

function toWinAnsiHex(value: string) {
  const special = new Map<number, number>([
    [0x0152, 0x8c], [0x0153, 0x9c], [0x0160, 0x8a], [0x0161, 0x9a], [0x0178, 0x9f],
    [0x017d, 0x8e], [0x017e, 0x9e], [0x0192, 0x83], [0x2013, 0x96], [0x2014, 0x97],
    [0x2018, 0x91], [0x2019, 0x92], [0x201a, 0x82], [0x201c, 0x93], [0x201d, 0x94],
    [0x2022, 0x95], [0x2026, 0x85], [0x20ac, 0x80], [0x2122, 0x99],
  ]);
  let output = "";
  for (const character of value) {
    const codePoint = character.codePointAt(0) ?? 0x3f;
    const byte = codePoint <= 0xff ? codePoint : special.get(codePoint) ?? 0x3f;
    output += byte.toString(16).padStart(2, "0");
  }
  return output.toUpperCase();
}

function formatCents(value: number) {
  const euros = Math.floor(value / 100);
  const cents = String(value % 100).padStart(2, "0");
  return `${euros},${cents} EUR`;
}

function partyProfessionalLines(party: MandatePdfData["mandateData"]["parties"]["mandant"]) {
  return party.partyStatus === "professional"
    ? [`Raison sociale : ${party.companyName ?? ""}`, `SIRET : ${party.siret ?? ""}`]
    : [];
}

function stableStringify(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(",")}]`;
  if (value && typeof value === "object") {
    return `{${Object.entries(value).sort(([left], [right]) => left.localeCompare(right)).map(([key, item]) => `${JSON.stringify(key)}:${stableStringify(item)}`).join(",")}}`;
  }
  return JSON.stringify(value) ?? "null";
}
