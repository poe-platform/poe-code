import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { PdfDocument, measureStandard14TextWidth, dictGet, resolvePageFonts, type PdfPlacedGlyph } from "@poe-code/pdf-ast";
import { docxEmbeddedFont } from "./docx-pdf-font.js";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeCliSync } from "./index.js";

// Actual LibreOffice WASM 24.8.8.0 output; compare each outline relative to its
// origin so the known page offset and independently rounded advances do not hide it.
function outline(glyph: PdfPlacedGlyph) {
  assert.ok(glyph.outline?.segments.length);
  return glyph.outline.segments.map(segment => Object.fromEntries(Object.entries(segment).map(([key, value]) =>
    [key, typeof value === "number" ? Math.round((value - (key.startsWith("x") ? glyph.matrix[4] : glyph.baselineY)) * 1000) : value])));
}

for (const style of ["regular", "bold", "italic", "bolditalic"]) for (const mode of ["command", "sync"]) for (const archival of [undefined, 1, 2]) {
  it(`embeds the actual WASM Times New Roman ${style} outlines (${mode}, PDF/A=${archival})`, async () => {
    const stem = `font-outline-times-${style}`;
    const input = new Uint8Array(readFileSync(new URL(`./fixtures/times-outlines/${stem}.docx`, import.meta.url)));
    const reference = PdfDocument.load(new Uint8Array(readFileSync(new URL(`./fixtures/times-outlines/${stem}-wasm.pdf`, import.meta.url))));
    const fs = createMemoryFuseFileSystem(), files = new Map([["/input.docx", input]]);
    await writeFuseFile(fs, "/input.docx", input);
    const args = ["--headless", "--convert-to", archival ? `pdf:writer_pdf_Export:{"SelectPdfVersion":{"type":"long","value":"${archival}"}}` : "pdf", "--outdir", "/", "/input.docx"];
    let stderr = "";
    const result = mode === "sync" ? runSofficeCliSync(args, files) : await createSofficeCommand().execute({
      command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal,
      stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}
    });
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
    const pdf = PdfDocument.load(mode === "sync" ? files.get("/input.pdf")! : await readFuseFile(fs, "/input.pdf"));
    const glyphs = pdf.getPage(0).evaluateDisplayList().glyphs;
    assert.equal(pdf.extractText().trim(), "HiMm0123");
    assert.ok(glyphs.every(glyph => glyph.fontSize === 24));
    const resources = pdf.cos.resolveDict(dictGet(pdf.getPage(0).pageDict, "Resources"));
    assert.equal([...resolvePageFonts(pdf.cos, resources).values()].filter(font => font.embeddedTrueType).length, 1);
    assert.deepEqual(glyphs.map(outline), reference.getPage(0).evaluateDisplayList().glyphs.map(outline));
    assert.deepEqual(mode === "sync" ? files.get("/input.docx") : await readFuseFile(fs, "/input.docx"), input);
  });
}

// Native Writer paint widths for "HiMm0123 ¯±µ·÷ AV", independently recorded
// with all four embedded faces; non-body Standard14 adapter checks stay below.
for (const [style, name, widths] of [
  ["Regular", "Times-Roman", [722, 277, 889, 777, 500, 500, 500, 500, 250, 500, 548, 576, 333, 548, 250, 722, 722]],
  ["Bold", "Times-Bold", [777, 277, 943, 833, 500, 500, 500, 500, 250, 500, 548, 576, 333, 548, 250, 722, 722]],
  ["Italic", "Times-Italic", [722, 277, 833, 722, 500, 500, 500, 500, 250, 500, 548, 576, 250, 548, 250, 610, 610]],
  ["BoldItalic", "Times-BoldItalic", [777, 277, 889, 777, 500, 500, 500, 500, 250, 500, 548, 576, 250, 548, 250, 666, 666]]
] as const) {
  it(`preserves Times ${style} advances, including differing fallback symbols`, () => {
    const font = docxEmbeddedFont(style, "Times New Roman");
    const text = "HiMm0123 ¯±µ·÷ AV";
    for (const character of text) {
      const expected = measureStandard14TextWidth(character, name, 1000);
      assert.equal(font.measureTextWidth(character, 1000), expected);
      assert.equal(Math.round(font.getAdvanceWidthUnits(font.getGlyphId(character.codePointAt(0)!)) * 1000 / font.unitsPerEm), expected);
    }
    const properties = (style.includes("Bold") ? "<w:b/>" : "") + (style.includes("Italic") ? "<w:i/>" : "");
    const input = createStoredZipArchive({"word/document.xml": new TextEncoder().encode(
      `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:rPr><w:rFonts w:ascii="Times New Roman"/><w:sz w:val="22"/><w:kern w:val="0"/>${properties}</w:rPr><w:t>${text}</w:t></w:r></w:p></w:body></w:document>`)});
    const files = new Map([["/input.docx", input]]);
    const result = runSofficeCliSync(["--convert-to", "pdf", "/input.docx"], files);
    assert.equal(result.exitCode, 0, result.stderr);
    const glyphs = PdfDocument.load(files.get("/input.pdf")!).getPage(0).evaluateDisplayList().glyphs;
    assert.equal(glyphs.map(glyph => glyph.unicode).join(""), text);
    for (const [index, glyph] of glyphs.entries()) assert.ok(Math.abs(glyph.advanceWidth - widths[index]! * 11 / 1000) < 0.001, glyph.unicode);
  });
}
