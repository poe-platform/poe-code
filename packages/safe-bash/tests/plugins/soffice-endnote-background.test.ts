import assert from "node:assert/strict";
import {test} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createStoredZipArchive, runSofficeCli} from "../../src/commands/soffice/index.js";

test("bundled soffice keeps an endnote background continuous across spaces", async () => {
  const ns = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
  const font = '<w:rFonts w:ascii="Arial"/><w:sz w:val="24"/>';
  const input = createStoredZipArchive(Object.fromEntries(Object.entries({
    "word/document.xml": `<w:document ${ns}><w:body><w:p><w:r><w:t>Body</w:t><w:endnoteReference w:id="1"/></w:r></w:p></w:body></w:document>`,
    "word/styles.xml": `<w:styles ${ns}><w:docDefaults><w:rPrDefault><w:rPr>${font}</w:rPr></w:rPrDefault></w:docDefaults></w:styles>`,
    "word/_rels/document.xml.rels": '<Relationships><Relationship Id="notes" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/endnotes" Target="endnotes.xml"/></Relationships>',
    "word/endnotes.xml": `<w:endnotes ${ns}><w:endnote w:id="1"><w:p><w:r><w:endnoteRef/></w:r><w:r><w:rPr>${font}<w:highlight w:val="yellow"/></w:rPr><w:t>HH HH</w:t></w:r><w:r><w:rPr>${font}</w:rPr><w:t>After</w:t></w:r></w:p></w:endnote></w:endnotes>`
  }).map(([name, xml]) => [name, new TextEncoder().encode(xml)])));
  const original = input.slice(), files = new Map([["/input.docx", input]]);
  const result = await runSofficeCli(["--headless", "--convert-to", "pdf", "/input.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  const page = PdfDocument.load(files.get("/input.pdf")!).getPage(0).evaluateDisplayList();
  const fills = page.paths.filter(path => path.fillColor?.r === 1 && path.fillColor.g === 1 && path.fillColor.b === 0);
  assert.equal(fills.length, 1, "one continuous fill across the complete endnote portion");
  const [rect] = fills[0]!.segments;
  assert.ok(rect?.kind === "rect");
  assert.ok(Math.abs(rect.width - (4 * 1479 + 569) * 12 / 2048) < 0.0001);
  const note = page.glyphs.slice(-10);
  assert.equal(note.map(glyph => glyph.unicode).join(""), "HH HHAfter");
  assert.ok(Math.abs(note[5]!.matrix[4] - note[0]!.matrix[4] - 38) < 0.0001);
  assert.deepEqual(files.get("/input.docx"), original);
});
