import assert from "node:assert/strict";
import {test} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createStoredZipArchive, evalSyncSoffice} from "../src/commands/soffice/index.js";

for (const [lineStyle, type] of [["none", "single"], ["none", "double"], ["solid", "none"]])
test(`bundled soffice preserves ${lineStyle}/${type} ODT overline with span resets`, () => {
  const input = createStoredZipArchive({
    "content.xml": new TextEncoder().encode(`<office:document-content xmlns:office="office" xmlns:style="style" xmlns:text="text" xmlns:fo="fo"><office:automatic-styles><style:style style:name="On" style:family="paragraph"><style:text-properties fo:font-family="Arial" fo:font-size="18pt" style:text-overline-style="${lineStyle}" style:text-overline-type="${type}" style:text-overline-width="auto"/></style:style><style:style style:name="Off" style:family="text"><style:text-properties style:text-overline-style="none" style:text-overline-type="none" style:text-overline-width="auto"/></style:style><style:style style:name="Partial" style:family="text"><style:text-properties style:text-overline-type="none"/></style:style></office:automatic-styles><office:body><office:text><text:p text:style-name="On">A<text:span text:style-name="Off">B</text:span>C<text:span text:style-name="Partial">D</text:span>E</text:p></office:text></office:body></office:document-content>`)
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
        && start.y > glyph.baselineY && start.y < glyph.baselineY + glyph.fontSize;
    });
    assert.equal(strokes.length, "ACE".includes(glyph.unicode) ? (type === "double" ? 2 : 1) : 0, glyph.unicode);
  }
});
