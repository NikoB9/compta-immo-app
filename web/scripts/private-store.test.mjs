import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import ts from "typescript";

async function loadStore(dir) {
  // Next.js removes the server-only marker at build time.
  for (const name of ["clamav-scanner", "private-store"]) {
    const source = await readFile(new URL("../src/server/documents/" + name + ".ts", import.meta.url), "utf8");
    const { outputText } = ts.transpileModule(source.replace(/^import "server-only";/u, ""), {
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
    });
    await writeFile(join(dir, name + ".js"), outputText);
  }
  return createRequire(import.meta.url)(join(dir, "private-store.js"));
}

test("private storage requires a clean verdict", { timeout: 15000 }, async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "compta-scan-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const { ScannedDocument, writePrivateDocument, readPrivateDocument, removePrivateDocument, makeProfileSignatureObjectKey } = await loadStore(dir);
  const root = join(dir, "documents");
  const store = async (key, bytes) => writePrivateDocument(key, await ScannedDocument.scan(bytes));
  process.env.PRIVATE_DOCUMENTS_DIR = root;
  process.env.NODE_ENV = "production";
  process.env.DOCUMENT_SCANNER_BYPASS_LOCAL = "true";
  delete process.env.DOCUMENT_SCANNER_HOST;
  const bytes = Buffer.alloc(65537, 65);
  const key = randomUUID() + "/" + randomUUID();
  const refused = async (status) => {
    await assert.rejects(store(key, bytes), { name: "PrivateDocumentError", status });
    await assert.rejects(readdir(root), { code: "ENOENT" });
  };
  await refused(503);

  let reply;
  let received;
  const server = createServer({ allowHalfOpen: true }, (socket) => {
    const chunks = [];
    socket.on("data", (chunk) => chunks.push(chunk));
    socket.on("end", () => {
      received = Buffer.concat(chunks);
      socket.end(reply);
    });
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => server.close());
  process.env.DOCUMENT_SCANNER_HOST = "127.0.0.1";
  process.env.DOCUMENT_SCANNER_PORT = String(server.address().port);
  for (const [response, status] of [
    ["stream: TestSignature FOUND\0", 415],
    ["stream: scan failed ERROR\0", 503],
    ["stream: OK", 503],
    ["", 503],
    ["x".repeat(8193) + "\0", 503],
  ]) {
    reply = response;
    await refused(status);
  }

  reply = "stream: OK\0";
  await store(key, bytes);
  assert.deepEqual(received, Buffer.concat([
    Buffer.from("zINSTREAM\0"), Buffer.from([0, 1, 0, 0]), bytes.subarray(0, 65536),
    Buffer.from([0, 0, 0, 1]), bytes.subarray(65536), Buffer.alloc(4),
  ]));
  assert.deepEqual(await readPrivateDocument(key), bytes);
  await removePrivateDocument(key);
  await assert.rejects(readPrivateDocument(key), { code: "ENOENT" });

  const profileKey = makeProfileSignatureObjectKey(randomUUID(), randomUUID());
  await store(profileKey, bytes);
  assert.deepEqual(await readPrivateDocument(profileKey), bytes);
  await removePrivateDocument(profileKey);
  await assert.rejects(readPrivateDocument(profileKey), { code: "ENOENT" });
  await assert.rejects(readPrivateDocument(`${profileKey}/extra`), { name: "PrivateDocumentError", status: 400 });
});
