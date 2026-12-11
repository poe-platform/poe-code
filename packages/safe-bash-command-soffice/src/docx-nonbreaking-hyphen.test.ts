import assert from "node:assert/strict";
import { it } from "node:test";
import { PdfDocument, dictGet, resolvePageFonts } from "@poe-code/pdf-ast";
import { createStoredZipArchive, runSofficeCli } from "./index.js";

for (const table of [false, true])
for (const [element, expected] of [["<w:noBreakHyphen/>", "Alpha‑Beta"], ["<w:t>-</w:t>", "Alpha-Beta"], ["<w:softHyphen/>", "AlphaBeta"]])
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
  assert.equal(pdf.extractText().trim(), expected);
  const glyphs = pdf.getPage(0).evaluateDisplayList().glyphs;
  assert.equal(new Set(glyphs.map(glyph => glyph.baselineY)).size, 1);
  if (expected!.includes("‑")) {
    const page = pdf.getPage(0);
    const resources = pdf.cos.resolveDict(dictGet(page.pageDict, "Resources"));
    assert.ok([...resolvePageFonts(pdf.cos, resources).values()].some(font =>
      font.embeddedTrueType?.getGlyphOutline(0x2011).length));
  }
  assert.deepEqual(files.get("/input.docx"), input);
});

it("moves a nonbreaking hyphen and its neighboring words together to the next line", async () => {
  const prefix = "x".repeat(77) + " ";
  const input = createStoredZipArchive({"word/document.xml": new TextEncoder().encode(
    `<w:document xmlns:w="w"><w:body><w:p><w:r><w:t xml:space="preserve">${prefix}Alpha</w:t><w:noBreakHyphen/><w:t>Beta</w:t></w:r></w:p></w:body></w:document>`)});
  const files = new Map([["/input.docx", input]]);
  const result = await runSofficeCli(["--convert-to", "pdf", "/input.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  const glyphs = PdfDocument.load(files.get("/input.pdf")!).getPage(0).evaluateDisplayList().glyphs;
  const last = glyphs.slice(-10);
  assert.equal(last.map(glyph => glyph.unicode).join(""), "Alpha‑Beta");
  assert.equal(new Set(last.map(glyph => glyph.baselineY)).size, 1);
  assert.notEqual(last[0]!.baselineY, glyphs[0]!.baselineY);
});
