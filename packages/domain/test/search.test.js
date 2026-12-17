import assert from "node:assert/strict";
import test from "node:test";
import { parseSearchQuery, searchExcerpt } from "../src/search.js";

test("a query becomes accent-free words that all have to match", () => {
  assert.deepEqual(parseSearchQuery("Électri  Petit"), [{ words: ["electri"], amountCents: null }, { words: ["petit"], amountCents: null }]);
  assert.deepEqual(parseSearchQuery("F-2026/01"), [{ words: ["f", "2026", "01"], amountCents: null }]);
  assert.deepEqual(parseSearchQuery("factures travaux gaz"), [
    { words: ["facture"], amountCents: null }, { words: ["travau"], amountCents: null }, { words: ["gaz"], amountCents: null },
  ]);
  assert.deepEqual(parseSearchQuery("% _ €"), []);
});

test("an amount is recognised alone or next to words", () => {
  assert.deepEqual(parseSearchQuery("109,07"), [{ words: ["109", "07"], amountCents: 10907 }]);
  assert.deepEqual(parseSearchQuery("durand 1 250,50 €"), [{ words: ["durand"], amountCents: null }, { words: ["1", "250", "50"], amountCents: 125050 }]);
  assert.equal(parseSearchQuery("12 3456").length, 2);
});

test("the excerpt shows the passage around the first match", () => {
  const text = `${"avant ".repeat(12)}Réfection de la toiture ${"après ".repeat(40)}`;
  const excerpt = searchExcerpt(text, parseSearchQuery("refec"));
  assert.match(excerpt, /^… avant .*⟦Réfection⟧ de la toiture après.* …$/u);
  assert.equal(searchExcerpt(text, parseSearchQuery("plomberie")), null);
});
