import { mkdirFusePath, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments } from "safe-bash-contracts";
import { PdfDocument, cosArray, cosDict, cosName, cosNumber, cosStream, dictGet, dictSet, type PdfCosNode } from "@poe-code/pdf-ast";
import { createQpdfCommand, runQpdfCli, runQpdfCliSync } from "./index.js";

// qpdf/qpdf@534fa9a3c02378ea4725d9361dde16bf3d3d3d32: qpdf/qtest/qpdf/erase-nntree.pdf
const original = readFileSync(new URL("./fixtures/erase-nntree.pdf", import.meta.url));
function graph(doc: PdfDocument, node: PdfCosNode | undefined): unknown {
  assert.ok(node, "missing graph node");
  if (node.kind === "ref") {
    const object = doc.cos.objects.get(node.objectNumber);
    assert.ok(object, "dangling reference"); assert.equal(object.generationNumber, node.generationNumber);
    return graph(doc, object.value);
  }
  if (node.kind === "array") return node.items.map(item => graph(doc, item));
  if (node.kind === "dict") return Object.fromEntries(node.entries.map(({ key, value }) => [key.decoded, graph(doc, value)]));
  if (node.kind === "string") return [...node.bytes];
  if (node.kind === "number" || node.kind === "boolean") return node.value;
  if (node.kind === "name") return node.decoded;
  if (node.kind === "null") return null;
  throw new Error(`Unexpected ${node.kind}`);
}
for (const route of ["command", "async", "sync"]) for (const variant of ["Erase", "QAKey", "metadata"]) for (const range of ["1", "1,1", "empty"]) {
  it(`preserves primary trailer graphs: ${route} ${variant} ${range}`, async () => {
    const source = PdfDocument.load(original), prefix = variant === "QAKey" ? "QAKey" : "Erase";
    if (variant === "QAKey") source.cos.trailer = { kind: "dict", entries: source.cos.trailer!.entries.map(entry => ({ ...entry, key: cosName(entry.key.decoded.replace("Erase", "QAKey")) })) };
    if (variant === "metadata") {
      source.setTitle("Primary title"); source.setAuthor("Primary author");
      dictSet(source.cos.resolveDict(source.cos.rootRef)!, "Metadata", source.cos.allocateObject(cosStream(new TextEncoder().encode("<metadata/>"))));
      const removed = source.addPage();
      dictSet(source.cos.trailer!, "RemovedPage", removed.ref);
      dictSet(source.cos.trailer!, "OldBranch", source.cos.allocateObject(cosDict({ Type: cosName("Pages"), Count: cosNumber(1), Kids: cosArray([removed.ref]) })));
      dictSet(source.cos.trailer!, "SelectedPage", source.getPage(0).ref);
    }
    const input = variant === "Erase" ? original : source.save();
    const args = [range === "empty" ? "--empty" : "in.pdf", "--pages", range === "empty" ? "in.pdf" : ".", range === "empty" ? "1" : range, "--", "out.pdf"];
    let output: Uint8Array;
    if (route === "command") {
      const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, "/scratch"); await writeFuseFile(fs, "/in.pdf", input);
      const carrier = createCommandArguments(args), errors: Uint8Array[] = [];
      const result = await createQpdfCommand().execute({ command: "qpdf", args: carrier.args, argumentValues: carrier, cwd: "/", env: { TMPDIR: "/scratch" }, fs: fs,
        signal: new AbortController().signal, stdin: (async function* () {})(), stdout: { async write() {} }, stderr: { async write(bytes: Uint8Array) { errors.push(bytes.slice()); } } });
      assert.equal(result.exitCode, 0, Buffer.concat(errors).toString()); assert.equal(Buffer.concat(errors).toString(), "");
      output = await readFuseFile(fs, "/out.pdf"); assert.deepEqual(await readFuseDirectory(fs, "/scratch"), []);
    } else {
      const files = new Map<string, Uint8Array>([["in.pdf", input]]);
      const result = await (route === "sync" ? runQpdfCliSync : runQpdfCli)(args, files);
      assert.equal(result.exitCode, 0, result.stderr); assert.equal(result.stderr, ""); output = files.get("out.pdf")!;
    }
    const doc = PdfDocument.load(output);
    assert.equal(doc.getPageCount(), range === "1,1" ? 2 : 1);
    for (let index = 0; index < doc.getPageCount(); index++) {
      assert.deepEqual(doc.getPage(index).getContentAst(), source.getPage(0).getContentAst());
      assert.deepEqual(doc.getPage(index).getSize(), source.getPage(0).getSize());
    }
    for (let number = 1; number <= 4; number++) {
      const key = `${prefix}${number}`, value = dictGet(doc.cos.trailer!, key);
      if (range === "empty") assert.equal(value, undefined);
      else assert.deepEqual(graph(doc, value), graph(source, dictGet(source.cos.trailer!, key)));
    }
    if (range !== "empty") {
      assert.deepEqual(graph(doc, doc.cos.idArray?.items[0]), graph(source, source.cos.idArray?.items[0]));
      if (variant === "metadata") {
        assert.equal(doc.getMetadata().title, "Primary title"); assert.equal(doc.getMetadata().author, "Primary author");
        assert.equal(doc.cos.resolve(dictGet(doc.cos.resolveDict(doc.cos.rootRef)!, "Metadata"))?.kind, "stream");
        for (const key of ["RemovedPage", "OldBranch"]) assert.equal(graph(doc, dictGet(doc.cos.trailer!, key)), null);
        const selected = dictGet(doc.cos.trailer!, "SelectedPage");
        assert.equal(selected?.kind, "ref");
        if (selected?.kind === "ref") assert.equal(selected.objectNumber, doc.getPage(0).ref.objectNumber);
      }
    } else assert.notEqual(doc.getMetadata().title, "Primary title");
  });
}
