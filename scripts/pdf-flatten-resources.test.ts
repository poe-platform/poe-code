import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { findPackageJSON } from "node:module";
import { dirname, join } from "node:path";
import { it, vi } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { mkdirFusePath, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { PdfDocument, dictGet, parseContentOperators, renderPdfPageToBitmap, type PdfCosDict } from "../packages/pdf-ast/src/index.js";

// Exercise the current producer before advancing the consumer's published pin.
const dependency = findPackageJSON("@poe-code/pdf-ast", new URL("../packages/safe-bash-command-qpdf/src/index.ts", import.meta.url))!;
vi.doMock(join(dirname(dependency), "dist/index.js"), () => import("../packages/pdf-ast/src/index.js"));
const { createQpdfCommand, runQpdfCli } = await import("../packages/safe-bash-command-qpdf/src/index.js");

for (const fixture of ["font-collision", "xobject-collision", "both-collision", "no-collision", "alias-collision"]) {
  for (const retained of [false, true]) {
    it(`preserves annotation resource namespaces (${fixture}, retained=${retained})`, async () => {
      const input = readFileSync(new URL(`../packages/pdf-ast/src/fixtures/annotation-resources/${fixture}.pdf`, import.meta.url));
      const original = PdfDocument.load(input);
      const expected = renderPdfPageToBitmap(original.cos, 0, { dpi: 72 });
      const args = ["in.pdf", "--flatten-annotations=all", "out.pdf"];
      let output: Uint8Array;
      if (retained) {
        const fs = createMemoryFuseFileSystem();
        await mkdirFusePath(fs, "/scratch"); await writeFuseFile(fs, "/in.pdf", input);
        const errors: Uint8Array[] = [];
        const result = await createQpdfCommand().execute({ command: "qpdf", args,
          cwd: "/", env: { TMPDIR: "/scratch" }, fs, signal: new AbortController().signal,
          stdin: (async function* () {})(), stdout: { async write() {} }, stderr: { async write(bytes) { errors.push(bytes); } } });
        assert.equal(result.exitCode, 0, Buffer.concat(errors).toString());
        output = await readFuseFile(fs, "/out.pdf");
        assert.equal(Buffer.compare(Buffer.from(await readFuseFile(fs, "/in.pdf")), input), 0);
        assert.deepEqual(await readFuseDirectory(fs, "/scratch"), []);
      } else {
        const files = new Map<string, Uint8Array>([["in.pdf", input]]);
        const result = await runQpdfCli(args, files);
        assert.equal(result.exitCode, 0, result.stderr);
        output = files.get("out.pdf")!;
      }
      const flattened = PdfDocument.load(output);
      assert.equal(dictGet(flattened.getPage(0).dict, "Annots"), undefined);
      function checkResources(bytes: Uint8Array, resources: PdfCosDict): void {
        for (const { operator, operands } of parseContentOperators(bytes)) {
          if (operator !== "Do" && operator !== "Tf") continue;
          const name = operands[0]; assert.equal(name?.kind, "name");
          if (name?.kind !== "name") continue;
          const category = flattened.cos.resolveDict(dictGet(resources, operator === "Do" ? "XObject" : "Font"));
          assert.ok(category, `${operator} resource category exists`);
          const resource = flattened.cos.resolve(dictGet(category, name.decoded));
          assert.ok(resource, `${operator} /${name.decoded} is defined in its own category`);
          if (operator === "Do") {
            assert.equal(resource.kind, "stream");
            if (resource.kind === "stream") checkResources(flattened.cos.decodeStream(resource), flattened.cos.resolveDict(dictGet(resource.dict, "Resources")) ?? resources);
          }
        }
      }
      checkResources(flattened.getPage(0).getRawContentStream(), flattened.getPage(0).getResourcesDict());
      const actual = renderPdfPageToBitmap(flattened.cos, 0, { dpi: 72, hideAnnotations: true });
      assert.equal(Buffer.compare(Buffer.from(actual.data), Buffer.from(expected.data)), 0, "all original pixels survive flattening");
      assert.match(flattened.extractText(), /PAGE/);
      assert.match(flattened.extractText(), /AP/);
      if (fixture === "alias-collision") assert.match(flattened.extractText(), /Alias/);
    });
  }
}
