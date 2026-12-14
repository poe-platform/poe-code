import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { PdfDocument, decodePdfString, dictGet } from "@poe-code/pdf-ast";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell, createMemoryFuseFileSystem, qpdfCommands } from "../../src/index.js";
import { runQpdfCli, runQpdfCliSync } from "../../src/commands/qpdf/index.js";

for (const fixture of ["input", "nop", "reversed", "shared"]) {
  for (const route of ["shell", "async", "sync"]) {
    test(`qpdf preserves same-page annotation relationships through ${route}: ${fixture}`, async () => {
      const bytes = await readFile(new URL(`../fixtures/annotation-associations/${fixture}.pdf`, import.meta.url));
      const fs = createMemoryFuseFileSystem();
      const shell = new Shell({ fs }).use(qpdfCommands());
      const files = new Map<string, Uint8Array>([["/input.pdf", bytes]]);
      async function copy(input: string, pages: string, output: string) {
        const args = [input, "--pages", ".", pages, "--", output];
        const result = route === "shell" ? await shell.exec(`qpdf ${args.join(" ")}`)
          : route === "async" ? await runQpdfCli(args, files) : runQpdfCliSync(args, files);
        assert.equal(result.exitCode, 0, result.stderr);
        return route === "shell" ? readFuseFile(fs, output) : files.get(output)!;
      }
      function verify(output: Uint8Array, count: number) {
        const document = PdfDocument.load(output), identities = new Set<number>();
        assert.equal(document.pageCount, count);
        for (const page of document.getPages()) {
          const annotations = document.cos.resolveArray(dictGet(page.dict, "Annots"))!.items;
          assert.equal(annotations.length, fixture === "shared" ? 4 : 3);
          const members = new Set(annotations.map(ref => {
            assert.equal(ref.kind, "ref");
            if (ref.kind !== "ref") throw new Error("Expected annotation reference");
            assert.ok(!identities.has(ref.objectNumber), "Copies must own distinct annotations");
            identities.add(ref.objectNumber);
            return ref.objectNumber;
          }));
          let relationships = 0;
          for (const ref of annotations) {
            const annotation = document.cos.resolveDict(ref)!;
            const owner = dictGet(annotation, "P");
            if (fixture === "nop") assert.equal(owner, undefined);
            else assert.partialDeepStrictEqual(owner, { kind: "ref", objectNumber: page.ref.objectNumber, generationNumber: page.ref.generationNumber });
            for (const key of ["Popup", "Parent", "IRT"]) {
              const target = dictGet(annotation, key);
              if (!target) continue;
              assert.equal(target.kind, "ref");
              assert.ok(target.kind === "ref" && members.has(target.objectNumber), `${key} must target an annotation on the same copied page`);
              if (key === "IRT") {
                const name = dictGet(document.cos.resolveDict(target)!, "NM");
                assert.ok(name?.kind === "string");
                assert.equal(decodePdfString(name), "root", "Replies must share the copied root note");
              }
              if (key === "Popup" || key === "Parent") {
                assert.ok(ref.kind === "ref");
                assert.partialDeepStrictEqual(dictGet(document.cos.resolveDict(target)!, key === "Popup" ? "Parent" : "Popup"), { kind: "ref", objectNumber: ref.objectNumber, generationNumber: ref.generationNumber });
              }
              relationships++;
            }
          }
          assert.equal(relationships, fixture === "shared" ? 4 : 3);
        }
      }
      try {
        await writeFuseFile(fs, "/input.pdf", bytes);
        verify(await copy("/input.pdf", "1,1", "/duplicate.pdf"), 2);
        for (const page of [1, 2]) verify(await copy("/duplicate.pdf", String(page), `/extracted-${page}.pdf`), 1);
      } finally {
        await shell.dispose();
        await fs.destroy();
      }
    });
  }
}
