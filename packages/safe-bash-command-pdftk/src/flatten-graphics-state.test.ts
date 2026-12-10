import { mkdirFusePath, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { expect, it } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { PdfDocument, cosArray, cosDict, cosName, cosNumber, cosStream, cosString, dictGet, dictSet, renderPdfPageToBitmap } from "@poe-code/pdf-ast";
import { createCommandArguments } from "safe-bash-contracts";
import { createPdftkCommand, runPdftkCli, runPdftkCliSync } from "./index.js";

for (const backend of ["sync", "async", "retained"]) {
  for (const state of ["0.1 w", "1 0 0 RG 0 1 0 rg", "2 0 0 2 30 20 cm", "0 0 5 5 re W n", "/Fade gs"]) {
    it(`isolates flattened appearances from ${state} (${backend})`, async () => {
      const doc = PdfDocument.create(), page = doc.addPage([100, 100]);
      dictSet(page.getResourcesDict(), "ExtGState", cosDict({ Fade: cosDict({ CA: cosNumber(0.1), ca: cosNumber(0.1) }) }));
      const drawing = "0 0 1 rg 5 5 10 10 re f\n";
      page.setRawContentStream(new TextEncoder().encode(drawing + state));
      const appearance = doc.cos.allocateObject(cosStream(new TextEncoder().encode("2 2 m 18 18 l 2 18 m 18 2 l S 8 8 4 4 re f"), {
        dict: cosDict({ Type: cosName("XObject"), Subtype: cosName("Form"), BBox: cosArray([0, 0, 20, 20].map(value => cosNumber(value))) }),
      }));
      const widgets = [30, 60].map(x => doc.cos.allocateObject(cosDict({
        Subtype: cosName("Widget"), FT: cosName("Btn"), T: cosString(`box${x}`),
        Rect: cosArray([x, 40, x + 20, 60].map(value => cosNumber(value))), AP: cosDict({ N: appearance }),
      })));
      dictSet(page.dict, "Annots", cosArray(widgets));
      dictSet(doc.cos.resolveDict(doc.cos.rootRef)!, "AcroForm", cosDict({ Fields: cosArray(widgets) }));
      const input = doc.save();
      page.setRawContentStream(new TextEncoder().encode(`q\n${drawing}${state}\nQ\n`));
      const expected = renderPdfPageToBitmap(doc.cos, 0, { dpi: 72 });
      const args = ["in.pdf", "output", "out.pdf", "flatten"];
      let output: Uint8Array;
      if (backend === "retained") {
        const fs = createMemoryFuseFileSystem();
        await mkdirFusePath(fs, "/scratch"); await writeFuseFile(fs, "/in.pdf", input);
        const carrier = createCommandArguments(args), errors: Uint8Array[] = [];
        const result = await createPdftkCommand().execute({ command: "pdftk", args: carrier.args, argumentValues: carrier,
          cwd: "/", env: { TMPDIR: "/scratch" }, fs: fs, signal: new AbortController().signal,
          stdin: (async function* () {})(), stdout: { async write() {} }, stderr: { async write(bytes) { errors.push(bytes); } } });
        expect(result.exitCode, errors.map(bytes => new TextDecoder().decode(bytes)).join("")).toBe(0);
        output = await readFuseFile(fs, "/out.pdf");
        expect(await readFuseDirectory(fs, "/scratch")).toEqual([]);
      } else {
        const files = new Map([["in.pdf", input]]);
        const result = await (backend === "sync" ? runPdftkCliSync : runPdftkCli)(args, files);
        expect(result.exitCode, result.stderr).toBe(0);
        output = files.get("out.pdf")!;
      }
      const flattened = PdfDocument.load(output);
      expect(flattened.getFormFields()).toHaveLength(0);
      expect(flattened.cos.resolveArray(dictGet(flattened.getPage(0).dict, "Annots"))?.items.length ?? 0).toBe(0);
      const actual = renderPdfPageToBitmap(flattened.cos, 0, { dpi: 72, hideAnnotations: true });
      expect(actual.data, "page and appearance pixels").toEqual(expected.data);
    });
  }
}
