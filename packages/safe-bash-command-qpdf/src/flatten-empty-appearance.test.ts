import assert from "node:assert/strict";
import { it } from "node:test";
import { PdfDocument, cosArray, cosDict, cosName, cosNumber, cosStream, cosString, dictGet, dictSet } from "@poe-code/pdf-ast";
import { runQpdfCli, runQpdfCliSync } from "./index.js";

for (const backend of ["sync", "async"]) {
  for (const mode of ["empty", "empty-state", "compressed-empty", "comment", "comment-state", "missing", "missing-state"]) {
    it(`preserves intentionally blank annotation appearances (${backend}, ${mode})`, async () => {
      const doc = PdfDocument.create(), page = doc.addPage([200, 200]);
      page.drawText("PAGE", { x: 10, y: 150 });
      const annotation = cosDict({
        Subtype: cosName("Stamp"), Contents: cosString("FALLBACK"),
        Rect: cosArray([10, 10, 110, 30].map(value => cosNumber(value))),
      });
      if (mode !== "missing") {
        const appearance = doc.cos.allocateObject(cosStream(Buffer.from(mode.startsWith("comment") ? "% intentionally blank" : ""), {
          compress: mode === "compressed-empty",
          dict: cosDict({ Type: cosName("XObject"), Subtype: cosName("Form"), BBox: cosArray([0, 0, 100, 20].map(value => cosNumber(value))) }),
        }));
        const selected = mode.endsWith("state");
        dictSet(annotation, "AP", cosDict({ N: selected ? cosDict({ Blank: appearance }) : appearance }));
        if (selected) dictSet(annotation, "AS", cosName(mode === "missing-state" ? "Absent" : "Blank"));
      }
      dictSet(page.dict, "Annots", cosArray([doc.cos.allocateObject(annotation)]));
      const input = doc.save(), args = ["in.pdf", "--flatten-annotations=all", "out.pdf"];
      const files = new Map([["in.pdf", input]]);
      const result = await (backend === "sync" ? runQpdfCliSync : runQpdfCli)(args, files);
      assert.equal(result.exitCode, 0, result.stderr);
      const output = files.get("out.pdf")!;
      const flattened = PdfDocument.load(output);
      assert.equal(dictGet(flattened.getPage(0).dict, "Annots"), undefined);
      const text = flattened.extractText();
      assert.ok(text.includes("PAGE"), "original page text retained");
      assert.equal(text.includes("FALLBACK"), mode === "missing", "only absent appearances use fallback text");
      if (mode === "empty" || mode === "empty-state" || mode === "compressed-empty") {
        assert.deepEqual(flattened.getPage(0).getRawContentStream(), page.getRawContentStream(), "empty appearances leave page content untouched");
      }
    });
  }
}
