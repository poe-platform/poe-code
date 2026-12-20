import assert from "node:assert/strict";
import {test} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createStoredZipArchive, runSofficeCliSync} from "../src/commands/soffice/index.js";

test("bundled synchronous soffice preserves ODT character rotation and resets", () => {
  const input = createStoredZipArchive({"content.xml": new TextEncoder().encode(
    '<office:document-content xmlns:office="office" xmlns:style="style" xmlns:text="text"><office:automatic-styles><style:style style:name="On" style:family="text"><style:text-properties style:text-rotation-angle="90" style:text-rotation-scale="line-height"/></style:style><style:style style:name="Off" style:family="text"><style:text-properties style:text-rotation-angle="0"/></style:style></office:automatic-styles><office:body><office:text><text:p>A<text:span text:style-name="On">BC<text:span text:style-name="Off">D</text:span>E</text:span>F</text:p></office:text></office:body></office:document-content>'
  )});
  const original = input.slice(), files = new Map([["/input.odt", input]]);
  const result = runSofficeCliSync(["--headless", "--convert-to", "pdf", "/input.odt"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(files.get("/input.odt"), original);
  const pdf = PdfDocument.load(files.get("/input.pdf")!);
  assert.equal(pdf.pageCount, 1);
  const glyphs = pdf.getPage(0).evaluateDisplayList().glyphs;
  assert.equal(glyphs.map(glyph => glyph.unicode).join(""), "ABCDEF");
  for (const glyph of glyphs) assert.deepEqual(glyph.matrix.slice(0, 4), "BCE".includes(glyph.unicode) ? [0, 1, -1, 0] : [1, 0, 0, 1], glyph.unicode);
});
