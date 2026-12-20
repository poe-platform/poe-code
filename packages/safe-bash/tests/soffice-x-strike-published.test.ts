import assert from "node:assert/strict";
import {test} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createStoredZipArchive, evalSyncSoffice} from "../src/commands/soffice/index.js";

test("bundled soffice clips X strikethrough and restores it after an off span", () => {
  const input = createStoredZipArchive({
    "content.xml": new TextEncoder().encode(`<office:document-content xmlns:office="office" xmlns:style="style" xmlns:text="text" xmlns:fo="fo"><office:automatic-styles><style:style style:name="On" style:family="paragraph"><style:text-properties fo:font-family="Arial" fo:font-size="18pt" style:text-line-through-style="solid" style:text-line-through-type="double" style:text-line-through-text="X"/></style:style><style:style style:name="Off" style:family="text"><style:text-properties style:text-line-through-style="none" style:text-line-through-type="none"/></style:style></office:automatic-styles><office:body><office:text><text:p text:style-name="On">A<text:span text:style-name="Off">B</text:span>C</text:p></office:text></office:body></office:document-content>`)
  });
  const original = input.slice(), files = new Map([["/input.odt", input]]);
  assert.notEqual(evalSyncSoffice(["--headless", "--convert-to", "pdf", "/input.odt"],
    path => files.get(path), (path, bytes) => {files.set(path, bytes); return true;}), undefined);
  assert.deepEqual(files.get("/input.odt"), original);
  assert.deepEqual([...files.keys()], ["/input.odt", "/input.pdf"]);
  const pdf = PdfDocument.load(files.get("/input.pdf")!);
  assert.equal(pdf.pageCount, 1);
  const page = pdf.getPage(0).evaluateDisplayList(), marks = page.glyphs.filter(glyph => glyph.unicode === "X");
  const body = page.glyphs.filter(glyph => glyph.unicode !== "X");
  assert.equal(body.map(glyph => glyph.unicode).join(""), "ABC");
  assert.equal(page.paths.length, 0);
  assert.equal(marks.length, 3);
  for (const glyph of body) {
    const middle = glyph.matrix[4] + glyph.advanceWidth / 2;
    assert.equal(marks.some(mark => mark.clipRect && mark.clipRect[0] <= middle && mark.clipRect[2] >= middle), glyph.unicode !== "B");
  }
});
