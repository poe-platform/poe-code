import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { mkdirFusePath, readFuseFile, readFuseDirectory, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createCommandArguments } from "safe-bash-contracts";
import { PdfDocument, dictGet, type PdfCosNode } from "@poe-code/pdf-ast";
import { createQpdfCommand, runQpdfCli, runQpdfCliSync } from "./index.js";

// Native QPDF 12.4.2 inline JSON for the accompanying unencrypted one-page PDF.
const input = readFileSync(new URL("./fixtures/json-trailer.pdf", import.meta.url));
const full = readFileSync(new URL("./fixtures/json-trailer.json", import.meta.url));
const original = PdfDocument.load(input);
function graph(document: PdfDocument, node: PdfCosNode | undefined): unknown {
  assert.ok(node, "missing trailer graph node");
  if (node.kind === "ref") {
    const object = document.cos.objects.get(node.objectNumber);
    assert.ok(object, "dangling trailer reference");
    assert.equal(object.generationNumber, node.generationNumber);
    return graph(document, object.value);
  }
  if (node.kind === "dict") return Object.fromEntries(node.entries.map(({ key, value }) => [key.decoded, graph(document, value)]));
  if (node.kind === "array") return node.items.map(item => graph(document, item));
  if (node.kind === "string") return [...node.bytes];
  if (node.kind === "boolean" || node.kind === "number") return node.value;
  if (node.kind === "name") return node.decoded;
  if (node.kind === "null") return null;
  throw new Error(`Unexpected ${node.kind}`);
}
for (const mode of ["rewrite", "empty", "full", "import"]) it(`retains trailer state through buffered JSON ${mode}`, async () => {
  const files = new Map<string, Uint8Array>([["in.pdf", input], ["patch.json", mode === "empty" ? Buffer.from('{"qpdf":[{"jsonversion":2},{}]}') : full]]);
  const args = mode === "import" ? ["--json-input", "patch.json", "out.pdf"] : ["in.pdf", ...(mode === "rewrite" ? [] : ["--update-from-json=patch.json"]), "out.pdf"];
  const result = runQpdfCliSync(args, files);
  assert.equal(result.exitCode, 0, result.stderr); assert.equal(result.stderr, "");
  verify(files.get("out.pdf")!);
});
function verify(bytes: Uint8Array) {
  const output = PdfDocument.load(bytes);
  assert.deepEqual(graph(output, output.cos.idArray?.items[0]), graph(original, original.cos.idArray?.items[0]));
  for (const key of ["QAFlag", "QAAudit"]) assert.deepEqual(graph(output, dictGet(output.cos.trailer!, key)), graph(original, dictGet(original.cos.trailer!, key)));
  assert.deepEqual(output.getMetadata(), original.getMetadata());
  assert.equal(output.getPageCount(), 1);
  assert.deepEqual(output.getPage(0).getContentAst(), original.getPage(0).getContentAst());
  assert.deepEqual(output.renderPageToPng(0), original.renderPageToPng(0));
  for (const key of ["Prev", "XRefStm"]) assert.equal(dictGet(output.cos.trailer!, key), undefined);
}
it("retains trailer state through the asynchronous Map API", async () => {
  const files = new Map<string, Uint8Array>([["in.pdf", input], ["patch.json", full]]);
  const result = await runQpdfCli(["in.pdf", "--update-from-json=patch.json", "out.pdf"], files);
  assert.equal(result.exitCode, 0, result.stderr); verify(files.get("out.pdf")!);
});
for (const mode of ["rewrite", "empty", "full", "import"]) it(`retains trailer state through retained JSON ${mode}`, async () => {
  const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, "/scratch");
  await writeFuseFile(fs, "/in.pdf", input); await writeFuseFile(fs, "/patch.json", mode === "empty" ? Buffer.from('{"qpdf":[{"jsonversion":2},{}]}') : full);
  const args = mode === "import" ? ["--json-input", "/patch.json", "/out.pdf"] : ["/in.pdf", ...(mode === "rewrite" ? [] : ["--update-from-json=/patch.json"]), "/out.pdf"];
  const carrier = createCommandArguments(args), errors: Uint8Array[] = [];
  const result = await createQpdfCommand().execute({ command: "qpdf", args: carrier.args, argumentValues: carrier, cwd: "/", env: { TMPDIR: "/scratch" }, fs,
    signal: new AbortController().signal, stdin: (async function* () {})(), stdout: { async write() {} }, stderr: { async write(bytes: Uint8Array) { errors.push(bytes.slice()); } } });
  assert.equal(result.exitCode, 0, Buffer.concat(errors).toString()); assert.equal(Buffer.concat(errors).toString(), "");
  verify(await readFuseFile(fs, "/out.pdf"));
  assert.deepEqual(await readFuseDirectory(fs, "/scratch"), []);
});
