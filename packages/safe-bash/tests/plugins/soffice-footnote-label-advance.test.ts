import assert from "node:assert/strict";
import {test} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createStoredZipArchive, runSofficeCliSync} from "../../src/commands/soffice/index.js";

for (const [family, kerning, advance] of [["Arial", 0, 6.1], ["Calibri", 2, 5.6]] as const)
test(`bundled soffice completes the ${family} footnote number advance`, () => {
  const w = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
  const properties = `<w:rFonts w:ascii="${family}"/><w:sz w:val="22"/><w:kern w:val="${kerning}"/>`;
  const input = createStoredZipArchive(Object.fromEntries(Object.entries({
    "word/document.xml": `<w:document xmlns:w="${w}"><w:body><w:p><w:r><w:t>Body</w:t><w:footnoteReference w:id="1"/></w:r></w:p></w:body></w:document>`,
    "word/styles.xml": `<w:styles xmlns:w="${w}"><w:docDefaults><w:rPrDefault><w:rPr>${properties}</w:rPr></w:rPrDefault></w:docDefaults></w:styles>`,
    "word/_rels/document.xml.rels": '<Relationships><Relationship Id="notes" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/footnotes" Target="footnotes.xml"/></Relationships>',
    "word/footnotes.xml": `<w:footnotes xmlns:w="${w}"><w:footnote w:id="1"><w:p><w:r><w:footnoteRef/></w:r><w:r><w:t>tttttttt</w:t></w:r></w:p></w:footnote></w:footnotes>`
  }).map(([name, value]) => [name, new TextEncoder().encode(value)])));
  const original = input.slice(), files = new Map([["/input.docx", input]]);
  const result = runSofficeCliSync(["--headless", "--convert-to", "pdf", "/input.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  const page = PdfDocument.load(files.get("/input.pdf")!).getPage(0);
  const display = page.evaluateDisplayList();
  const glyphs = display.glyphs.filter(glyph => glyph.baselineY === display.glyphs.at(-1)!.baselineY);
  assert.equal(glyphs.map(glyph => glyph.unicode).join(""), "1tttttttt");
  assert.ok(Math.abs(glyphs[1]!.matrix[4] - glyphs[0]!.matrix[4] - advance) < 0.0001);
  assert.deepEqual(files.get("/input.docx"), original);
});
