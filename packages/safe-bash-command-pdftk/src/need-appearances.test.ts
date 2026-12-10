import { mkdirFusePath, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { PdfDocument, dictGet, dictSet, generateDocumentFormAppearancesSteps, renderPdfPageToBitmap } from "@poe-code/pdf-ast";
import { createCommandArguments } from "safe-bash-contracts";
import { createPdftkCommand, runPdftkCli, runPdftkCliSync } from "./index.js";

// Reduced qpdf resource-from-dr.pdf: populated text field with a stale appearance.
const fixture = new Uint8Array(readFileSync(new URL("../../../tests/fixtures/media/form-need-appearances.pdf", import.meta.url)));
for (const mode of ["command", "async", "sync"]) for (const duplicate of [false, true]) for (const flag of [true, false]) {
  it(`preserves form appearance state (${mode}, duplicate=${duplicate}, NeedAppearances=${flag})`, async () => {
    const source = PdfDocument.load(fixture);
    const form = source.cos.resolveDict(dictGet(source.cos.resolveDict(source.cos.rootRef)!, "AcroForm"))!;
    if (!flag) for (const step of generateDocumentFormAppearancesSteps(source.cos)) void step;
    dictSet(form, "NeedAppearances", { kind: "boolean", value: flag });
    const input = source.save();
    const args = ["in.pdf", "cat", ...(duplicate ? ["1", "1"] : ["1"]), "output", "out.pdf"];
    let output: Uint8Array;
    if (mode === "command") {
      const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, "/scratch"); await writeFuseFile(fs, "/in.pdf", input);
      const carrier = createCommandArguments(args), errors: Uint8Array[] = [];
      const result = await createPdftkCommand().execute({ command: "pdftk", args: carrier.args, argumentValues: carrier,
        cwd: "/", env: { TMPDIR: "/scratch" }, fs: fs, signal: new AbortController().signal,
        stdin: (async function* () {})(), stdout: { async write() {} }, stderr: { async write(bytes) { errors.push(bytes); } } });
      assert.equal(result.exitCode, 0, Buffer.concat(errors).toString());
      output = await readFuseFile(fs, "/out.pdf");
      assert.deepEqual(await readFuseDirectory(fs, "/scratch"), []);
    } else {
      const files = new Map([["in.pdf", input]]);
      const result = await (mode === "sync" ? runPdftkCliSync : runPdftkCli)(args, files);
      assert.equal(result.exitCode, 0, result.stderr);
      output = files.get("out.pdf")!;
    }
    const copied = PdfDocument.load(output);
    const copiedForm = copied.cos.resolveDict(dictGet(copied.cos.resolveDict(copied.cos.rootRef)!, "AcroForm"))!;
    const actual = copied.cos.resolve(dictGet(copiedForm, "NeedAppearances"));
    assert.equal(actual?.kind, "boolean");
    assert.equal(actual?.kind === "boolean" && actual.value, flag);
    assert.equal(copied.getPageCount(), duplicate ? 2 : 1);
    assert.ok(copied.getFormFields().length > 0);
    assert.ok(copied.getFormFields().every(field => field.value === "abc"));
    if (!flag) {
      const expected = renderPdfPageToBitmap(source.cos, 0, { dpi: 24 });
      for (let index = 0; index < copied.getPageCount(); index++) {
        assert.deepEqual(renderPdfPageToBitmap(copied.cos, index, { dpi: 24 }).data, expected.data);
      }
    }
    for (const page of copied.getPages()) {
      const widgets = copied.cos.resolveArray(dictGet(page.dict, "Annots"))!;
      assert.equal(widgets.items.length, 1);
      const widget = copied.cos.resolveDict(widgets.items[0])!;
      assert.ok(dictGet(widget, "AP"), "preserves the existing appearance");
    }
  });
}
