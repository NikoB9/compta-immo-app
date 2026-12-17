import assert from "node:assert/strict";
import test from "node:test";
import { distinctPath, freePath, pathKey, storageName } from "../src/storage-names.js";

test("a name keeps its accents and loses what OneDrive refuses", () => {
  assert.equal(storageName("Électricité & Fils / n° 12: \"été\" #1 100%", "x"), "Électricité & Fils - n° 12- 'été' -1 100");
  assert.equal(storageName("  ~$brouillon.  ", "x"), "brouillon");
  assert.equal(storageName("a_vti_b", "x"), "avtib");
  for (const name of ["CON", "lpt1", "desktop.ini", "Forms"]) assert.equal(storageName(name, "x"), `${name}_`);
  for (const name of ["", " ", "...", "///", "\u0000"]) assert.equal(storageName(name, "Sans nom"), "Sans nom");
});

test("a long name is cut without breaking a character or leaving a final space", () => {
  assert.equal(storageName("🏠".repeat(200), "x", 10), "🏠".repeat(10));
  assert.equal(storageName(`${"a".repeat(9)} suite`, "x", 10), "a".repeat(9));
});

test("two files never share a path, whatever their case", () => {
  const taken = new Set([pathKey("2026/Bien/Facture.pdf")]);
  assert.equal(freePath(taken, "2026/Bien", "facture", ".pdf", "id1"), "2026/Bien/facture (id1).pdf");
  assert.equal(freePath(taken, "2026/Bien", "Autre v1.2", ".pdf", "id2"), "2026/Bien/Autre v1.2.pdf");
  assert.equal(freePath(taken, "2026/Bien", "Autre v1.2", ".pdf", "id3"), "2026/Bien/Autre v1.2 (id3).pdf");
});
