import assert from "node:assert/strict";
import {test} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createStoredZipArchive, evalSyncSoffice} from "../src/commands/soffice/index.js";

for (const emphasis of ["dot above", "dot", "above dot"])
test(`bundled synchronous soffice preserves ODT ${emphasis} emphasis and span resets`, () => {
  const input = createStoredZipArchive({
    "content.xml": new TextEncoder().encode(`<office:document-content xmlns:office="office" xmlns:style="style" xmlns:text="text"><office:automatic-styles><style:style style:name="On" style:family="paragraph"><style:text-properties style:text-emphasize="${emphasis}"/></style:style><style:style style:name="Off" style:family="text"><style:text-properties style:text-emphasize="none"/></style:style></office:automatic-styles><office:body><office:text><text:p text:style-name="On">A<text:span text:style-name="Off">B</text:span>C</text:p><text:p>D</text:p></office:text></office:body></office:document-content>`)
  });
  const original = input.slice(), files = new Map([["/input.odt", input]]);
  assert.notEqual(evalSyncSoffice(["--headless", "--convert-to", "pdf", "/input.odt"],
    path => files.get(path), (path, bytes) => {files.set(path, bytes); return true;}), undefined);
  assert.deepEqual(files.get("/input.odt"), original);
  assert.deepEqual([...files.keys()], ["/input.odt", "/input.pdf"]);
  const pdf = PdfDocument.load(files.get("/input.pdf")!);
  assert.equal(pdf.pageCount, 1);
  const {glyphs, paths} = pdf.getPage(0).evaluateDisplayList();
  assert.equal(glyphs.map(glyph => glyph.unicode).join(""), "ABCD");
  assert.equal(paths.length, 2);
  for (const [index, path] of paths.entries()) {
    const glyph = glyphs[index * 2]!;
    const points = path.segments.flatMap(segment => "x" in segment ? [segment] : []);
    assert.ok(points.every(point => point.x > glyph.matrix[4] && point.x < glyph.matrix[4] + glyph.advanceWidth));
    assert.ok(points.every(point => point.y > glyph.baselineY + glyph.fontSize));
  }
});
