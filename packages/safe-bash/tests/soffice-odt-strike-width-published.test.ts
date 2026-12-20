import assert from "node:assert/strict";
import {test} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createStoredZipArchive, evalSyncSoffice} from "../src/commands/soffice/index.js";

test("bundled soffice resolves width-only ODT strikes inside inherited double strikes", () => {
  const input = createStoredZipArchive({
    "content.xml": new TextEncoder().encode('<office:document-content xmlns:office="office" xmlns:style="style" xmlns:text="text"><office:automatic-styles><style:style style:name="Double" style:family="paragraph"><style:text-properties style:text-line-through-style="solid" style:text-line-through-type="double"/></style:style><style:style style:name="Bold" style:family="text"><style:text-properties style:text-line-through-width="bold"/></style:style><style:style style:name="Off" style:family="text"><style:text-properties style:text-line-through-width="auto"/></style:style></office:automatic-styles><office:body><office:text><text:p text:style-name="Double">A<text:span text:style-name="Bold">B</text:span>C<text:span text:style-name="Off">D</text:span>E</text:p></office:text></office:body></office:document-content>')
  });
  const original = input.slice(), files = new Map([["/input.odt", input]]);
  assert.notEqual(evalSyncSoffice(["--headless", "--convert-to", "pdf", "/input.odt"],
    path => files.get(path), (path, bytes) => {files.set(path, bytes); return true;}), undefined);
  assert.deepEqual(files.get("/input.odt"), original);
  assert.deepEqual([...files.keys()], ["/input.odt", "/input.pdf"]);
  const page = PdfDocument.load(files.get("/input.pdf")!).getPage(0).evaluateDisplayList();
  assert.equal(page.glyphs.map(glyph => glyph.unicode).join(""), "ABCDE");
  for (const glyph of page.glyphs) {
    const middle = glyph.matrix[4] + glyph.advanceWidth / 2;
    const strokes = page.paths.filter(path => {
      const [start, end] = path.segments;
      return start?.kind === "move" && end?.kind === "line" && start.x < middle && end.x > middle && start.y > glyph.baselineY && start.y < glyph.baselineY + 9;
    });
    assert.equal(strokes.length, glyph.unicode === "D" ? 0 : glyph.unicode === "B" ? 1 : 2, glyph.unicode);
    if (glyph.unicode === "B") assert.equal(strokes[0]!.strokeWidth, 1.2);
  }
});
