import assert from "node:assert/strict";
import {test} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createStoredZipArchive, evalSyncSoffice} from "../src/commands/soffice/index.js";

for (const type of ["single", "double"] as const)
for (const width of ["auto", "bold"] as const)
test(`bundled synchronous soffice preserves ODT ${type} ${width} wave underlines and span resets`, () => {
  const input = createStoredZipArchive({
    "content.xml": new TextEncoder().encode(`<office:document-content xmlns:office="office" xmlns:style="style" xmlns:text="text"><office:automatic-styles><style:style style:name="On" style:family="paragraph"><style:text-properties style:text-underline-style="wave" style:text-underline-type="${type}" style:text-underline-width="${width}"/></style:style><style:style style:name="Off" style:family="text"><style:text-properties style:text-underline-type="none"/></style:style></office:automatic-styles><office:body><office:text><text:p text:style-name="On">A<text:span text:style-name="Off">B</text:span>C</text:p><text:p>D</text:p></office:text></office:body></office:document-content>`)
  });
  const original = input.slice(), files = new Map([["/input.odt", input]]);
  assert.notEqual(evalSyncSoffice(["--headless", "--convert-to", "pdf", "/input.odt"],
    path => files.get(path), (path, bytes) => {files.set(path, bytes); return true;}), undefined);
  assert.deepEqual(files.get("/input.odt"), original);
  assert.deepEqual([...files.keys()], ["/input.odt", "/input.pdf"]);
  const pdf = PdfDocument.load(files.get("/input.pdf")!);
  assert.equal(pdf.pageCount, 1);
  const page = pdf.getPage(0).evaluateDisplayList();
  assert.equal(page.glyphs.map(glyph => glyph.unicode).join(""), "ABCD");
  for (const glyph of page.glyphs) {
    const middle = glyph.matrix[4] + glyph.advanceWidth / 2;
    const strokes = page.paths.filter(path => {
      const points = path.segments.filter(segment => segment.kind === "move" || segment.kind === "cubic");
      return points.some(point => point.x < middle) && points.some(point => point.x > middle)
        && points.every(point => point.y < glyph.baselineY && point.y > glyph.baselineY - 9);
    });
    assert.equal(strokes.length, "AC".includes(glyph.unicode) ? type === "double" ? 2 : 1 : 0, glyph.unicode);
    for (const stroke of strokes) {
      assert.ok(stroke.segments.some(segment => segment.kind === "cubic"));
      assert.equal(stroke.strokeWidth, type === "single" && width === "bold" ? 0.15 : 0.05);
    }
  }
});
