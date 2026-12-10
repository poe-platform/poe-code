import { mkdirFusePath, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import { it } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { PdfDocument, cosArray, cosDict, cosName, cosNumber, cosStream, cosString, dictGet, dictSet, renderPdfPageToBitmap } from "@poe-code/pdf-ast";
import { createCommandArguments } from "safe-bash-contracts";
import { createQpdfCommand, runQpdfCli, runQpdfCliSync } from "./index.js";

for (const backend of ["sync", "async", "retained"]) {
  for (const mode of ["all", "print", "screen"]) {
    for (const control of ["overflow", "reversed", "shear", "inset", "hidden", "no-view", "no-print"]) {
      it(`clips flattened appearance BBox (${backend}, ${mode}, ${control})`, async () => {
        const doc = PdfDocument.create(), page = doc.addPage([200, 200]);
        const shear = control === "shear";
        const paint = control === "inset" ? "5 5 40 30 re f" : "-20 -20 90 80 re f";
        const appearance = doc.cos.allocateObject(cosStream(new TextEncoder().encode(`q 0 0 1 rg ${paint} Q`), {
          dict: cosDict({ Type: cosName("XObject"), Subtype: cosName("Form"),
            BBox: cosArray((control === "reversed" ? [50, 40, 0, 0] : [0, 0, 50, 40]).map(value => cosNumber(value))),
            Matrix: cosArray((shear ? [1, 0.2, 0.3, 1, 0, 0] : [1, 0, 0, 1, 0, 0]).map(value => cosNumber(value))) }),
        }));
        const flags = control === "hidden" ? 6 : control === "no-view" ? 36 : control === "no-print" ? 0 : 4;
        const widget = doc.cos.allocateObject(cosDict({
          Subtype: cosName("Widget"), FT: cosName("Btn"), T: cosString("box"), F: cosNumber(flags),
          Rect: cosArray([75, 80, 125, 120].map(value => cosNumber(value))), AP: cosDict({ N: appearance }),
        }));
        dictSet(page.dict, "Annots", cosArray([widget]));
        dictSet(doc.cos.resolveDict(doc.cos.rootRef)!, "AcroForm", cosDict({ Fields: cosArray([widget]) }));
        const input = doc.save();
        const admitted = control !== "hidden" && !(mode === "print" && control === "no-print") && !(mode === "screen" && control === "no-view");
        // Explicit reference clipping in appearance coordinates, after the complete placement matrix.
        page.setRawContentStream(new TextEncoder().encode(admitted
          ? `q ${shear ? 50 / 62 : 1} 0 0 ${shear ? 40 / 50 : 1} 75 80 cm ${shear ? "1 0.2 0.3 1 0 0 cm" : ""} 0 0 50 40 re W n 0 0 1 rg ${paint} Q`
          : ""));
        const expected = renderPdfPageToBitmap(doc.cos, 0, { dpi: 72, hideAnnotations: true });
        const args = ["in.pdf", `--flatten-annotations=${mode}`, "out.pdf"];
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
          assert.deepEqual(await readFuseDirectory(fs, "/scratch"), []);
        } else {
          const files = new Map([["in.pdf", input]]);
          const result = await (backend === "sync" ? runQpdfCliSync : runQpdfCli)(args, files);
          assert.equal(result.exitCode, 0, result.stderr);
          output = files.get("out.pdf")!;
        }
        const flattened = PdfDocument.load(output);
        assert.equal(flattened.getFormFields().length, 0);
        assert.equal(flattened.cos.resolveArray(dictGet(flattened.getPage(0).dict, "Annots"))?.items.length ?? 0, 0);
        const actual = renderPdfPageToBitmap(flattened.cos, 0, { dpi: 72, hideAnnotations: true });
        assert.equal(Buffer.compare(Buffer.from(actual.data), Buffer.from(expected.data)), 0, "clipped appearance pixels");
      });
    }
  }
}
