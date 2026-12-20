import assert from "node:assert/strict";
import {test} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createStoredZipArchive, runSofficeCliSync} from "../src/commands/soffice/index.js";

test("bundled synchronous soffice resolves signed named ODT font sizes", () => {
  const encode = (text: string) => new TextEncoder().encode(text);
  const namespaces = 'xmlns:office="office" xmlns:style="style" xmlns:text="text" xmlns:fo="fo"';
  const input = createStoredZipArchive({
    "content.xml": encode(`<office:document-content ${namespaces}><office:automatic-styles><style:style style:name="Auto" style:family="paragraph"><style:text-properties style:font-size-rel="4pt"/></style:style></office:automatic-styles><office:body><office:text><text:p text:style-name="Plus">Abc Def</text:p><text:p text:style-name="Minus">Abc Def</text:p><text:p text:style-name="Auto">Abc Def</text:p></office:text></office:body></office:document-content>`),
    "styles.xml": encode(`<office:document-styles ${namespaces}><office:styles><style:style style:name="Plus" style:family="paragraph"><style:text-properties style:font-size-rel="4pt"/></style:style><style:style style:name="Minus" style:family="paragraph"><style:text-properties style:font-size-rel="-4pt"/></style:style></office:styles></office:document-styles>`)
  });
  const original = input.slice(), files = new Map([["/input.odt", input]]);
  const result = runSofficeCliSync(["--headless", "--convert-to", "pdf", "/input.odt"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(files.get("/input.odt"), original);
  const pdf = PdfDocument.load(files.get("/input.pdf")!);
  assert.equal(pdf.pageCount, 1);
  const glyphs = pdf.getPage(0).evaluateDisplayList().glyphs;
  assert.equal(glyphs.map(glyph => glyph.unicode).join(""), "Abc Def".repeat(3));
  assert.deepEqual([...new Set(glyphs.map(glyph => glyph.fontSize))], [15, 7, 11]);
});
