import assert from "node:assert/strict";
import { it } from "node:test";
import { PdfDocument, dictGet, resolvePageFonts } from "@poe-code/pdf-ast";
import { createStoredZipArchive, runSofficeCli } from "./index.js";
import { docxDocumentPrefix, docxDocumentSuffix, docxMetadata } from "./docx-parts.js";

for (const table of [false, true])
for (const [element, expected] of [["<w:noBreakHyphen/>", "Alpha‑Beta"], ["<w:t>-</w:t>", "Alpha-Beta"]])
it(`preserves DOCX hyphen semantics in ${table ? "table" : "body"}: ${element}`, async () => {
  const paragraph = `<w:p><w:r><w:t>Alpha</w:t>${element}<w:t>Beta</w:t></w:r></w:p>`;
  const input = createStoredZipArchive({"word/document.xml": new TextEncoder().encode(
    `<w:document xmlns:w="w"><w:body>${table ? `<w:tbl><w:tr><w:tc>${paragraph}</w:tc></w:tr></w:tbl>` : paragraph}</w:body></w:document>`)});
  const files = new Map([["/input.docx", input]]);
  const textResult = await runSofficeCli(["--convert-to", "txt", "/input.docx"], files);
  assert.equal(textResult.exitCode, 0, textResult.stderr);
  assert.equal(new TextDecoder().decode(files.get("/input.txt")).trim(), expected);
  const result = await runSofficeCli(["--headless", "--convert-to", "pdf", "/input.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  const pdf = PdfDocument.load(files.get("/input.pdf")!);
  assert.equal(pdf.extractText().trim(), table ? expected : expected!.replaceAll("‑", "-"));
  const glyphs = pdf.getPage(0).evaluateDisplayList().glyphs;
  assert.equal(new Set(glyphs.map(glyph => glyph.baselineY)).size, 1);
  if (expected!.includes("‑")) {
    const page = pdf.getPage(0);
    const resources = pdf.cos.resolveDict(dictGet(page.pageDict, "Resources"));
    assert.ok([...resolvePageFonts(pdf.cos, resources).values()].some(font =>
      font.embeddedTrueType?.getGlyphOutline(table ? 0x2011 : 0x2d).length));
  }
  assert.deepEqual(files.get("/input.docx"), input);
});

it("moves a nonbreaking hyphen and its neighboring words together to the next line", async () => {
  const input = createStoredZipArchive({
    ...Object.fromEntries(Object.entries(docxMetadata).map(([name, text]) => [name, new TextEncoder().encode(text)])),
    "word/document.xml": new TextEncoder().encode(docxDocumentPrefix +
      '<w:p><w:r><w:rPr><w:rFonts w:ascii="Arial" w:hAnsi="Arial"/><w:sz w:val="24"/></w:rPr><w:t xml:space="preserve">xxx Alpha</w:t><w:noBreakHyphen/><w:t>Beta</w:t></w:r></w:p>' +
      '<w:sectPr><w:pgSz w:w="2880" w:h="4320"/><w:pgMar w:top="720" w:bottom="720" w:left="720" w:right="720"/></w:sectPr>' + docxDocumentSuffix)
  });
  const files = new Map([["/input.docx", input]]);
  const result = await runSofficeCli(["--convert-to", "pdf", "/input.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  const glyphs = PdfDocument.load(files.get("/input.pdf")!).getPage(0).evaluateDisplayList().glyphs;
  assert.equal(new Set(glyphs.map(glyph => glyph.baselineY)).size, 2);
  assert.equal(glyphs.filter(glyph => glyph.baselineY === glyphs[0]!.baselineY).map(glyph => glyph.unicode).join(""), "xxx ");
  const last = glyphs.slice(-10);
  assert.equal(last.map(glyph => glyph.unicode).join(""), "Alpha-Beta");
  assert.equal(new Set(last.map(glyph => glyph.baselineY)).size, 1);
  assert.notEqual(last[0]!.baselineY, glyphs[0]!.baselineY);
});
