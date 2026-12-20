import assert from "node:assert/strict";
import {test} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createStoredZipArchive, evalSyncSoffice} from "../src/commands/soffice/index.js";

test("bundled synchronous soffice clears color-only underlines and keeps complete red declarations", () => {
  const input = createStoredZipArchive({
    "content.xml": new TextEncoder().encode('<office:document-content xmlns:office="office" xmlns:style="style" xmlns:text="text" xmlns:fo="fo"><office:automatic-styles><style:style style:name="Parent" style:family="paragraph"><style:text-properties style:text-underline-style="solid" style:text-underline-type="single" style:text-underline-width="auto" fo:color="#3466A3"/></style:style><style:style style:name="Reset" style:family="text"><style:text-properties style:text-underline-color="#D02030"/></style:style><style:style style:name="Complete" style:family="paragraph" style:parent-style-name="Parent"><style:text-properties style:text-underline-style="solid" style:text-underline-type="single" style:text-underline-width="auto" style:text-underline-color="#D02030"/></style:style></office:automatic-styles><office:body><office:text><text:p text:style-name="Parent">A<text:span text:style-name="Reset">B</text:span>C</text:p><text:p text:style-name="Complete">D</text:p></office:text></office:body></office:document-content>')
  });
  const original = input.slice(), files = new Map([["/input.odt", input]]);
  assert.notEqual(evalSyncSoffice(["--headless", "--convert-to", "pdf", "/input.odt"],
    path => files.get(path), (path, bytes) => {files.set(path, bytes); return true;}), undefined);
  assert.deepEqual(files.get("/input.odt"), original);
  assert.deepEqual([...files.keys()], ["/input.odt", "/input.pdf"]);
  const page = PdfDocument.load(files.get("/input.pdf")!).getPage(0).evaluateDisplayList();
  assert.equal(page.glyphs.map(glyph => glyph.unicode).join(""), "ABCD");
  assert.equal(page.paths.length, 3, "only A, C and the complete red declaration remain underlined");
  for (const glyph of page.glyphs) {
    const middle = glyph.matrix[4] + glyph.advanceWidth / 2;
    const strokes = page.paths.filter(path => {
      const [start, end] = path.segments;
      return start?.kind === "move" && end?.kind === "line" && start.x < middle && end.x > middle && start.y < glyph.baselineY && start.y > glyph.baselineY - 5;
    });
    assert.equal(strokes.length, glyph.unicode === "B" ? 0 : 1, glyph.unicode);
    for (const stroke of strokes) {
      const expected = glyph.unicode === "D" ? [208, 32, 48] : [52, 102, 163];
      assert.deepEqual([stroke.strokeColor!.r, stroke.strokeColor!.g, stroke.strokeColor!.b].map(channel => Math.round(channel * 255)), expected);
    }
  }
});
