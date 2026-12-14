import { mkdirFusePath, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { PdfDocument, cosArray, cosDict, cosName, cosNumber, cosStream, cosString, dictGet, dictSet, renderPdfPageToBitmap } from "@poe-code/pdf-ast";
import { createCommandArguments } from "safe-bash-contracts";
import { createQpdfCommand, runQpdfCli, runQpdfCliSync } from "./index.js";

// qpdf/qpdf@534fa9a3c02378ea4725d9361dde16bf3d3d3d32, qpdf/qtest/qpdf/sample-form.pdf.
const sample = readFileSync(new URL("./fixtures/sample-form.pdf", import.meta.url));
for (const backend of ["sync", "async", "retained"]) {
  for (const mode of ["original", "control", "missing-off", "missing-state", "real-off"]) {
    it(`preserves selected annotation appearances (${backend}, ${mode})`, async () => {
      const real = mode === "original" || mode === "control";
      const doc = real ? PdfDocument.load(sample) : PdfDocument.create();
      const page = real ? doc.getPage(0) : doc.addPage([200, 200]);
      if (mode === "control") {
        const widget = doc.cos.objects.get(15)!.value;
        assert.equal(widget.kind, "dict");
        if (widget.kind === "dict") {
          dictSet(widget, "AS", cosName("Yes"));
          dictSet(widget, "V", cosName("Yes"));
        }
      }
      if (!real) {
        page.drawText("Base content", { x: 10, y: 150 });
        const appearance = (text: string) => doc.cos.allocateObject(cosStream(Buffer.from(`BT /F1 12 Tf (${text}) Tj ET`), {
          dict: cosDict({ BBox: cosArray([0, 0, 100, 20].map(v => cosNumber(v))), Resources: page.getResourcesDict() })
        }));
        const state = mode === "missing-state" ? "Absent" : "Off";
        const normal = cosDict({ Yes: appearance("Selected") });
        if (mode === "real-off") dictSet(normal, "Off", appearance("Off visual"));
        const widget = doc.cos.allocateObject(cosDict({ Subtype: cosName("Widget"), FT: cosName("Btn"), T: cosString("answer"),
          AS: cosName(state), V: cosName(state), Rect: cosArray([10, 10, 110, 30].map(v => cosNumber(v))), AP: cosDict({ N: normal }) }));
        dictSet(page.dict, "Annots", cosArray([widget]));
        dictSet(doc.cos.resolveDict(doc.cos.rootRef)!, "AcroForm", cosDict({ Fields: cosArray([widget]) }));
      }
      const input = mode === "original" ? sample : doc.save();
      const args = ["in.pdf", "--flatten-annotations=all", "out.pdf"];
      let output: Uint8Array;
      if (backend === "retained") {
        const fs = createMemoryFuseFileSystem();
        await mkdirFusePath(fs, "/scratch"); await writeFuseFile(fs, "/in.pdf", input);
        const carrier = createCommandArguments(args), errors: Uint8Array[] = [];
        const result = await createQpdfCommand().execute({ command: "qpdf", args: carrier.args, argumentValues: carrier,
          cwd: "/", env: { TMPDIR: "/scratch" }, fs: fs, signal: new AbortController().signal,
          stdin: (async function* () {})(), stdout: { async write() {} }, stderr: { async write(bytes) { errors.push(bytes); } } });
        assert.equal(result.exitCode, 0, Buffer.concat(errors).toString());
        output = await readFuseFile(fs, "/out.pdf");
      } else {
        const files = new Map([["in.pdf", input]]);
        const result = await (backend === "sync" ? runQpdfCliSync : runQpdfCli)(args, files);
        assert.equal(result.exitCode, 0, result.stderr);
        output = files.get("out.pdf")!;
      }
      const flattened = PdfDocument.load(output), flattenedPage = flattened.getPage(0);
      assert.equal(dictGet(flattened.cos.resolveDict(flattened.cos.rootRef)!, "AcroForm"), undefined);
      assert.equal(dictGet(flattenedPage.dict, "Annots"), undefined);
      for (const object of flattened.cos.objects.values()) {
        const subtype = object.value.kind === "dict" ? dictGet(object.value, "Subtype") : undefined;
        assert.ok(subtype?.kind !== "name" || subtype.decoded !== "Widget");
      }
      const content = Buffer.from(flattenedPage.getRawContentStream()).toString();
      assert.ok(content.includes(Buffer.from(page.getRawContentStream()).toString()), "original page content retained");
      if (real) {
        const expected = renderPdfPageToBitmap(doc.cos, 0, { dpi: 72 });
        const actual = renderPdfPageToBitmap(flattened.cos, 0, { dpi: 72, hideAnnotations: true });
        assert.equal(Buffer.compare(Buffer.from(actual.data), Buffer.from(expected.data)), 0, "selected checkmarks remain painted");
      } else {
        assert.equal(flattened.extractText().trim(), mode === "real-off" ? "Base content\n\nOff visual" : "Base content");
      }
    });
  }
}
