import assert from "node:assert/strict";
import { it } from "vitest";
import { PdfDocument, cosArray, cosDict, cosName, cosString, dictGet, dictSet } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { mkdirFusePath, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createPdftkCommand } from "../packages/safe-bash-command-pdftk/src/index.js";
import { createQpdfCommand, runQpdfCli, runQpdfCliSync } from "../packages/safe-bash-command-qpdf/src/index.js";

for (const mode of ["sync", "buffered", "retained"]) for (const specs of [[".", "2,1,2"], [".", "2", ".", "1,2"]]) {
  it(`preserves direct, action, named and bookmark links after removing an extra copy (${mode}, ${specs})`, async () => {
    const source = PdfDocument.create(), first = source.addPage(), target = source.addPage();
    const dest = cosArray([target.ref, cosName("Fit")]);
    for (const page of [first, target]) dictSet(page.dict, "Annots", cosArray([
      cosDict({ Subtype: cosName("Link"), Dest: dest }),
      cosDict({ Subtype: cosName("Link"), A: cosDict({ S: cosName("GoTo"), D: dest }) }),
      cosDict({ Subtype: cosName("Link"), Dest: cosString("target") })
    ]));
    const root = source.cos.resolveDict(source.cos.rootRef)!;
    dictSet(root, "Names", cosDict({ Dests: cosDict({ Names: cosArray([cosString("target"), dest]) }) }));
    dictSet(root, "Dests", cosDict({ legacy: dest }));
    dictSet(root, "OpenAction", dest);
    dictSet(root, "Outlines", cosDict({ First: cosDict({ Title: cosString("Target"), Dest: dest }) }));
    const files = new Map([["input.pdf", source.save()]]);
    const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, "/scratch");
    await writeFuseFile(fs, "/input.pdf", files.get("input.pdf")!);
    for (const [input, selection, output, count] of [["input.pdf", specs, "duplicate.pdf", 3], ["duplicate.pdf", [".", "1,2"], "trimmed.pdf", 2]] as const) {
      const args = [input, "--pages", ...selection, "--", output];
      let bytes: Uint8Array;
      if (mode === "retained") {
        const result = await createQpdfCommand().execute({ command: "qpdf", args, cwd: "/", env: { TMPDIR: "/scratch" }, fs,
          signal: new AbortController().signal, stdin: (async function* (): AsyncGenerator<Uint8Array> {})(),
          stdout: { async write() { assert.fail("Unexpected stdout"); } }, stderr: { async write(bytes) { assert.fail(Buffer.from(bytes).toString()); } } });
        assert.equal(result.exitCode, 0); bytes = await readFuseFile(fs, `/${output}`);
        assert.deepEqual(await readFuseDirectory(fs, "/scratch"), []);
      } else {
        const result = await (mode === "sync" ? runQpdfCliSync : runQpdfCli)(args, files);
        assert.equal(result.exitCode, 0, result.stderr); bytes = files.get(output)!;
      }
      const doc = PdfDocument.load(bytes), expected = { kind: "ref", objectNumber: doc.getPage(0).ref.objectNumber, generationNumber: 0 };
      assert.equal(doc.getPageCount(), count);
      for (const page of doc.getPages()) {
        const annotations = doc.cos.resolveArray(dictGet(page.dict, "Annots"))!;
        const direct = doc.cos.resolveDict(annotations.items[0])!, action = doc.cos.resolveDict(annotations.items[1])!;
        assert.partialDeepStrictEqual(doc.cos.resolveArray(dictGet(direct, "Dest"))!.items[0], expected);
        assert.partialDeepStrictEqual(doc.cos.resolveArray(dictGet(doc.cos.resolveDict(dictGet(action, "A"))!, "D"))!.items[0], expected);
        assert.equal(doc.cos.resolve(dictGet(doc.cos.resolveDict(annotations.items[2])!, "Dest"))?.kind, "string");
      }
      const catalog = doc.cos.resolveDict(doc.cos.rootRef)!;
      const names = doc.cos.resolveDict(dictGet(catalog, "Names"))!, destinations = doc.cos.resolveDict(dictGet(names, "Dests"))!;
      const named = doc.cos.resolveArray(dictGet(destinations, "Names"))!;
      assert.partialDeepStrictEqual(doc.cos.resolveArray(named.items[1])!.items[0], expected);
      assert.partialDeepStrictEqual(doc.cos.resolveArray(dictGet(doc.cos.resolveDict(dictGet(catalog, "Dests"))!, "legacy"))!.items[0], expected);
      assert.partialDeepStrictEqual(doc.cos.resolveArray(dictGet(catalog, "OpenAction"))!.items[0], expected);
      const outline = doc.cos.resolveDict(dictGet(doc.cos.resolveDict(dictGet(catalog, "Outlines"))!, "First"))!;
      assert.partialDeepStrictEqual(doc.cos.resolveArray(dictGet(outline, "Dest"))!.items[0], expected);
    }
  });
}

for (const mode of ["buffered", "retained", "pdftk"]) it(`keeps copied popup/reply associations after extraction (${mode})`, async () => {
  const source = PdfDocument.create(), page = source.addPage();
  const note = source.cos.allocateObject(cosDict({ Subtype: cosName("Text"), P: page.ref }));
  const popup = source.cos.allocateObject(cosDict({ Subtype: cosName("Popup"), Parent: note, P: page.ref }));
  const reply = source.cos.allocateObject(cosDict({ Subtype: cosName("Text"), IRT: note, P: page.ref }));
  dictSet(source.cos.resolveDict(note)!, "Popup", popup);
  dictSet(page.dict, "Annots", cosArray([reply, popup, note]));
  const files = new Map([["input.pdf", source.save()]]);
  const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, "/scratch");
  await writeFuseFile(fs, "/input.pdf", files.get("input.pdf")!);
  try {
    for (const [input, selection, output] of [["input.pdf", "1", "single.pdf"], ["input.pdf", "1,1", "duplicate.pdf"], ["duplicate.pdf", "2", "extracted.pdf"]] as const) {
      const args = mode === "pdftk" ? [input, "cat", ...selection.split(","), "output", output]
        : [input, "--pages", ".", selection, "--", output];
      let bytes: Uint8Array;
      if (mode === "buffered") {
        const result = await runQpdfCli(args, files);
        assert.equal(result.exitCode, 0, result.stderr); bytes = files.get(output)!;
      } else {
        const command = mode === "pdftk" ? createPdftkCommand() : createQpdfCommand();
        const result = await command.execute({ command: mode === "pdftk" ? "pdftk" : "qpdf", args, cwd: "/", env: { TMPDIR: "/scratch" }, fs,
          signal: new AbortController().signal, stdin: (async function* (): AsyncGenerator<Uint8Array> {})(),
          stdout: { async write() { assert.fail("Unexpected stdout"); } }, stderr: { async write(bytes) { assert.fail(Buffer.from(bytes).toString()); } } });
        assert.equal(result.exitCode, 0); bytes = await readFuseFile(fs, `/${output}`);
      }
      const document = PdfDocument.load(bytes);
      assert.equal(document.pageCount, selection === "1,1" ? 2 : 1);
      for (const page of document.getPages()) {
        const refs = document.cos.resolveArray(dictGet(page.dict, "Annots"))!.items;
        assert.equal(refs.length, 3);
        for (const [index, key, target] of [[0, "IRT", 2], [1, "Parent", 2], [2, "Popup", 1]] as const) {
          const dict = document.cos.resolveDict(refs[index])!, expected = refs[target]!;
          assert.equal(expected.kind, "ref");
          if (expected.kind !== "ref") throw new Error("Expected indirect annotation");
          assert.partialDeepStrictEqual(dictGet(dict, key), { kind: "ref", objectNumber: expected.objectNumber, generationNumber: expected.generationNumber });
          assert.partialDeepStrictEqual(dictGet(dict, "P"), { kind: "ref", objectNumber: page.ref.objectNumber });
        }
      }
      assert.deepEqual(await readFuseDirectory(fs, "/scratch"), []);
    }
  } finally { await fs.destroy(); }
});
