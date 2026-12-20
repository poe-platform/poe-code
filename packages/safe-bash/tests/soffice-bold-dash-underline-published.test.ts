import assert from "node:assert/strict";
import {test} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createStoredZipArchive, evalSyncSoffice} from "../src/commands/soffice/index.js";

for (const [pattern, lengths] of [["dash", [4, 2]], ["long-dash", [8, 2]], ["dot-dash", [4, 2, 1, 2]], ["dot-dot-dash", [4, 2, 1, 2, 1, 2]]] as const)
test(`bundled soffice preserves bold ${pattern} ODT underlines across auto and off resets`, () => {
  const input = createStoredZipArchive({
    "content.xml": new TextEncoder().encode(`<office:document-content xmlns:office="office" xmlns:style="style" xmlns:text="text" xmlns:fo="fo"><office:automatic-styles><style:style style:name="On" style:family="paragraph"><style:text-properties fo:font-family="Arial" fo:font-size="18pt" style:text-underline-style="${pattern}" style:text-underline-type="single" style:text-underline-width="bold"/></style:style><style:style style:name="Thin" style:family="text"><style:text-properties style:text-underline-style="${pattern}" style:text-underline-type="single" style:text-underline-width="auto"/></style:style><style:style style:name="Off" style:family="text"><style:text-properties style:text-underline-style="none" style:text-underline-type="none" style:text-underline-width="auto"/></style:style></office:automatic-styles><office:body><office:text><text:p text:style-name="On">A<text:span text:style-name="Thin">B</text:span>C<text:span text:style-name="Off">D</text:span>E</text:p></office:text></office:body></office:document-content>`)
  });
  const original = input.slice(), files = new Map([["/input.odt", input]]);
  assert.notEqual(evalSyncSoffice(["--headless", "--convert-to", "pdf", "/input.odt"],
    path => files.get(path), (path, bytes) => {files.set(path, bytes); return true;}), undefined);
  assert.deepEqual(files.get("/input.odt"), original);
  assert.deepEqual([...files.keys()], ["/input.odt", "/input.pdf"]);
  const pdf = PdfDocument.load(files.get("/input.pdf")!);
  assert.equal(pdf.pageCount, 1);
  const page = pdf.getPage(0).evaluateDisplayList();
  assert.equal(page.glyphs.map(glyph => glyph.unicode).join(""), "ABCDE");
  for (const glyph of page.glyphs) {
    const middle = glyph.matrix[4] + glyph.advanceWidth / 2;
    const strokes = page.paths.filter(path => {
      const [start, end] = path.segments;
      return start?.kind === "move" && end?.kind === "line" && start.x < middle && end.x > middle
        && start.y < glyph.baselineY && start.y > glyph.baselineY - 9;
    });
    assert.equal(strokes.length, Number(glyph.unicode !== "D"), glyph.unicode);
    for (const stroke of strokes) {
      assert.equal(stroke.strokeWidth, glyph.unicode === "B" ? 1 : 1.9, glyph.unicode);
      assert.deepEqual(stroke.dashArray, lengths.map(length => length * stroke.strokeWidth!));
    }
  }
});
