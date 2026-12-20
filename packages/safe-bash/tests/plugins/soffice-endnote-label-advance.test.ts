import assert from "node:assert/strict";
import {test} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createStoredZipArchive, evalSyncSoffice} from "../../src/commands/soffice/index.js";

for (const [family, size, advance] of [["Arial", 11, 2.45], ["Times New Roman", 12.5, 3.45]] as const)
test(`bundled soffice rounds the ${family} endnote label advance`, () => {
  const ns = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
  const input = createStoredZipArchive(Object.fromEntries(Object.entries({
    "word/document.xml": `<w:document ${ns}><w:body><w:p><w:r><w:t>Body</w:t><w:endnoteReference w:id="1"/></w:r></w:p></w:body></w:document>`,
    "word/styles.xml": `<w:styles ${ns}><w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="${family}" w:hAnsi="${family}"/><w:sz w:val="${size * 2}"/></w:rPr></w:rPrDefault></w:docDefaults></w:styles>`,
    "word/_rels/document.xml.rels": '<Relationships><Relationship Id="notes" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/endnotes" Target="endnotes.xml"/></Relationships>',
    "word/endnotes.xml": `<w:endnotes ${ns}><w:endnote w:id="1"><w:p><w:r><w:endnoteRef/></w:r><w:r><w:t>tt</w:t></w:r></w:p></w:endnote></w:endnotes>`
  }).map(([name, xml]) => [name, new TextEncoder().encode(xml)])));
  const original = input.slice(), files = new Map([["/input.docx", input]]);
  const result = evalSyncSoffice(["--headless", "--convert-to", "pdf", "/input.docx"],
    path => files.get(path), (path, bytes) => {files.set(path, bytes); return true;});
  assert.notEqual(result, undefined);
  const glyphs = PdfDocument.load(files.get("/input.pdf")!).getPage(0).evaluateDisplayList().glyphs;
  assert.equal(glyphs.map(glyph => glyph.unicode).join(""), "Bodyiitt");
  const [label, body] = glyphs.slice(-3);
  assert.ok(Math.abs(body!.matrix[4] - label!.matrix[4] - advance) < 0.0001);
  assert.equal(body!.baselineY, label!.baselineY);
  assert.deepEqual(files.get("/input.docx"), original);
});
