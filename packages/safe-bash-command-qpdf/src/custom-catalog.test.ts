import { mkdirFusePath, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments } from "safe-bash-contracts";
import { PdfDocument, cosArray, cosDict, cosName, cosNumber, cosStream, dictGet, dictSet } from "@poe-code/pdf-ast";
import { createQpdfCommand, runQpdfCli, runQpdfCliSync } from "./index.js";

// qpdf/qpdf@534fa9a3c02378ea4725d9361dde16bf3d3d3d32:
// qpdf/qtest/qpdf/dangling-bad-xref-dangling-out.pdf
const original = readFileSync(new URL("./fixtures/custom-catalog.pdf", import.meta.url));
for (const route of ["command", "async", "sync"]) for (const range of ["1", "1,1", "rewrite", "removed"]) {
  for (const [reference, expected] of [["9 0", "potato"], ["5 0", 44], ["8 0", null], ["9 1", undefined]] as const) {
    it(`preserves custom catalog values: ${route} ${range} ${reference}`, async () => {
      let input: Uint8Array = Buffer.from(original.toString("latin1").replace("/Q1 9 0 R", `/Q1 ${reference} R`), "latin1");
      if (range === "removed") {
        const source = PdfDocument.load(input), removed = source.addPage(), catalog = source.cos.resolveDict(source.cos.rootRef)!;
        dictSet(catalog, "RemovedPage", removed.ref);
        dictSet(catalog, "OldBranch", source.cos.allocateObject(cosDict({ Type: cosName("Pages"), Count: cosNumber(1), Kids: cosArray([removed.ref]) })));
        dictSet(catalog, "Metadata", source.cos.allocateObject(cosStream(new TextEncoder().encode("<metadata/>"))));
        input = source.save();
      }
      const args = ["in.pdf", ...(range === "rewrite" ? [] : ["--pages", ".", range === "removed" ? "1" : range, "--"]), ...(range === "removed" ? ["--remove-metadata"] : []), "out.pdf"];
      let output: Uint8Array;
      if (route === "command") {
        const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, "/scratch"); await writeFuseFile(fs, "/in.pdf", input);
        const carrier = createCommandArguments(args), errors: Uint8Array[] = [];
        const result = await createQpdfCommand().execute({ command: "qpdf", args: carrier.args, argumentValues: carrier, cwd: "/", env: { TMPDIR: "/scratch" }, fs: fs,
          signal: new AbortController().signal, stdin: (async function* () {})(), stdout: { async write() {} }, stderr: { async write(bytes: Uint8Array) { errors.push(bytes.slice()); } } });
        assert.equal(result.exitCode, 0, Buffer.concat(errors).toString());
        assert.equal(Buffer.concat(errors).toString(), "");
        output = await readFuseFile(fs, "/out.pdf");
        assert.deepEqual(await readFuseDirectory(fs, "/scratch"), []);
      } else {
        const files = new Map<string, Uint8Array>([["in.pdf", input]]);
        const result = await (route === "sync" ? runQpdfCliSync : runQpdfCli)(args, files);
        assert.equal(result.exitCode, 0, result.stderr); assert.equal(result.stderr, "");
        output = files.get("out.pdf")!;
      }
      const doc = PdfDocument.load(output), source = PdfDocument.load(input);
      assert.equal(doc.getPageCount(), range === "1,1" ? 2 : 1);
      const catalog = doc.cos.resolveDict(doc.cos.rootRef)!;
      if (range === "removed") {
        for (const key of ["RemovedPage", "OldBranch", "Metadata"]) {
          const value = doc.cos.resolve(dictGet(catalog, key));
          assert.ok(!value || value.kind === "null", key);
        }
        const trees = [...doc.cos.objects.values()].filter(object => {
          const type = object.value.kind === "dict" ? dictGet(object.value, "Type") : undefined;
          return type?.kind === "name" && type.decoded === "Pages";
        });
        assert.equal(trees.length, 1);
      }
      const value = doc.cos.resolve(dictGet(catalog, "Q1"));
      if (expected === undefined) assert.ok(!value || value.kind === "null");
      else if (expected === null) { assert.equal(value?.kind, "array"); if (value?.kind === "array") { assert.equal(value.items.length, 1); assert.equal(value.items[0]?.kind, "null"); } }
      else if (typeof expected === "number") { assert.equal(value?.kind, "number"); if (value?.kind === "number") assert.equal(value.value, expected); }
      else { assert.equal(value?.kind, "string"); if (value?.kind === "string") assert.equal(new TextDecoder().decode(value.bytes), expected); }
      const nested = doc.cos.resolveArray(dictGet(catalog, "AlsoDangling"))!;
      assert.equal(nested.items[0]?.kind, "null");
      const tree = dictGet(catalog, "Pages"), nestedTree = dictGet(doc.cos.resolveDict(nested.items[1])!, "yes");
      assert.equal(tree?.kind, "ref"); assert.equal(nestedTree?.kind, "ref");
      if (tree?.kind === "ref" && nestedTree?.kind === "ref") assert.equal(nestedTree.objectNumber, tree.objectNumber);
      for (let index = 0; index < doc.getPageCount(); index++) {
        assert.deepEqual(doc.getPage(index).getSize(), source.getPage(0).getSize());
        assert.deepEqual(doc.getPage(index).getContentAst(), source.getPage(0).getContentAst());
      }
      if (range === "rewrite" && reference === "5 0") assert.ok(!Buffer.from(output).includes(Buffer.from("(potato)")));
    });
  }
}
