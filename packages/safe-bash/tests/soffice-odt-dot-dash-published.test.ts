import assert from "node:assert/strict";
import {test} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createStoredZipArchive, runSofficeCliSync} from "safe-bash-command-soffice";

test("bundled soffice preserves dot-dash underlines around nested resets", () => {
  const input = createStoredZipArchive({
    "content.xml": new TextEncoder().encode('<office:document-content xmlns:office="office" xmlns:style="style" xmlns:text="text" xmlns:fo="fo"><office:automatic-styles><style:style style:name="On" style:family="text"><style:text-properties style:text-underline-style="dot-dash" style:text-underline-type="single" style:text-underline-width="auto"/></style:style><style:style style:name="Off" style:family="text"><style:text-properties style:text-underline-style="none" style:text-underline-type="none" style:text-underline-width="auto"/></style:style></office:automatic-styles><office:body><office:text><text:p>X<text:span text:style-name="On">A<text:span text:style-name="Off">B</text:span>C</text:span>Y</text:p></office:text></office:body></office:document-content>')
  });
  const original = input.slice(), files = new Map([["/input.odt", input]]);
  const result = runSofficeCliSync(["--headless", "--convert-to", "pdf", "/input.odt"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(files.get("/input.odt"), original);
  assert.deepEqual([...files.keys()], ["/input.odt", "/input.pdf"]);
  const page = PdfDocument.load(files.get("/input.pdf")!).getPage(0).evaluateDisplayList();
  assert.equal(page.glyphs.map(glyph => glyph.unicode).join(""), "XABCY");
  assert.equal(page.paths.length, 2);
  for (const glyph of page.glyphs) {
    const middle = glyph.matrix[4] + glyph.advanceWidth / 2;
    const strokes = page.paths.filter(path => {
      const [start, end] = path.segments;
      return start?.kind === "move" && end?.kind === "line" && start.x < middle && end.x > middle && start.y < glyph.baselineY && start.y > glyph.baselineY - 5;
    });
    assert.equal(strokes.length, glyph.unicode === "A" || glyph.unicode === "C" ? 1 : 0, glyph.unicode);
    for (const stroke of strokes) {
      const width = stroke.strokeWidth;
      assert.deepEqual(stroke.dashArray, [4 * width, 2 * width, width, 2 * width]);
    }
  }
});
