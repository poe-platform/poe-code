import assert from "node:assert/strict";
import {test} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createStoredZipArchive, evalSyncSoffice} from "../src/commands/soffice/index.js";

test("bundled synchronous soffice preserves ODT overlines and explicit resets", () => {
  const input = createStoredZipArchive({
    "content.xml": new TextEncoder().encode('<office:document-content xmlns:office="office" xmlns:style="style" xmlns:text="text"><office:automatic-styles><style:style style:name="On" style:family="paragraph"><style:text-properties style:text-overline-style="solid" style:text-overline-type="single" style:text-overline-width="auto"/></style:style><style:style style:name="Off" style:family="text"><style:text-properties style:text-overline-style="none"/></style:style></office:automatic-styles><office:body><office:text><text:p text:style-name="On">A<text:span text:style-name="Off">B</text:span>C</text:p><text:p>D</text:p></office:text></office:body></office:document-content>')
  });
  const original = input.slice(), files = new Map([["/input.odt", input]]);
  assert.notEqual(evalSyncSoffice(["--headless", "--convert-to", "pdf", "/input.odt"],
    path => files.get(path), (path, bytes) => {files.set(path, bytes); return true;}), undefined);
  assert.deepEqual(files.get("/input.odt"), original);
  assert.deepEqual([...files.keys()], ["/input.odt", "/input.pdf"]);
  const page = PdfDocument.load(files.get("/input.pdf")!).getPage(0).evaluateDisplayList();
  assert.equal(page.glyphs.map(glyph => glyph.unicode).join(""), "ABCD");
  for (const glyph of page.glyphs) {
    const middle = glyph.matrix[4] + glyph.advanceWidth / 2;
    const strokes = page.paths.filter(path => {
      const [start, end] = path.segments;
      return start?.kind === "move" && end?.kind === "line" && start.x < middle && end.x > middle && start.y > glyph.baselineY && start.y < glyph.baselineY + glyph.fontSize;
    });
    assert.equal(strokes.length, "AC".includes(glyph.unicode) ? 1 : 0, glyph.unicode);
    for (const stroke of strokes) assert.equal(stroke.strokeWidth, 0.6);
  }
});
