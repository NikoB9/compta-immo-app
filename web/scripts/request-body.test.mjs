import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import ts from "typescript";

async function load(t, name) {
  const dir = await mkdtemp(join(tmpdir(), "compta-http-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  // Next.js removes the server-only marker at build time.
  const source = await readFile(new URL(`../src/server/http/${name}.ts`, import.meta.url), "utf8");
  const { outputText } = ts.transpileModule(source.replace(/^import "server-only";/u, ""), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  });
  await writeFile(join(dir, `${name}.js`), outputText);
  return createRequire(import.meta.url)(join(dir, `${name}.js`));
}

const post = (body, headers = {}) => new Request("http://localhost/", { method: "POST", body, headers });

test("a body shorter than its declared length is refused", async (t) => {
  const { readBytesBody, readFormBody } = await load(t, "request-body");
  const bytes = new Uint8Array([1, 2, 3, 4]);
  assert.deepEqual(await readBytesBody(post(bytes, { "content-length": "4" }), 4), bytes);
  assert.deepEqual(await readBytesBody(post(bytes), 4), bytes);
  await assert.rejects(readBytesBody(post(bytes, { "content-length": "9" }), 10), { status: 400, message: /incomplet/ });
  await assert.rejects(readBytesBody(new Request("http://localhost/", { method: "POST", headers: { "content-length": "9" } }), 10), { status: 400 });
  await assert.rejects(readBytesBody(post(bytes), 3), { status: 413 });

  const form = new FormData();
  form.set("file", new File([bytes], "reçu d’été.pdf"));
  const encoded = new Response(form);
  const type = encoded.headers.get("content-type");
  const whole = new Uint8Array(await encoded.arrayBuffer());
  const read = await readFormBody(post(whole, { "content-type": type }), 1024 * 1024);
  assert.equal(read.get("file").name, "reçu d’été.pdf");
  assert.deepEqual(new Uint8Array(await read.get("file").arrayBuffer()), bytes);
  await assert.rejects(readFormBody(post(whole.subarray(0, whole.length - 20), { "content-type": type }), 1024 * 1024), { status: 400 });
  await assert.rejects(readFormBody(post(new Uint8Array(1024 * 1024 + 200 * 1024), { "content-type": type }), 1024 * 1024), { status: 413, message: /1 Mio/ });
});

test("any file name fits in a download header", async (t) => {
  const { contentDisposition } = await load(t, "content-disposition");
  const name = "Mandat d’achat (été) n°1*.pdf";
  const value = new Headers({ "content-disposition": contentDisposition("attachment", name) }).get("content-disposition");
  assert.match(value, /^attachment; filename\*=UTF-8''[\w%.~!-]+$/);
  assert.equal(decodeURIComponent(value.split("''")[1]), name);
});
