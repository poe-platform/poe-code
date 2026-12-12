import assert from "node:assert/strict";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeCliSync } from "./index.js";

// Recorded LibreOffice WASM 24.8 PDF stroke centers below the glyph baseline.
for (const [family, size, offsets, width] of [
  ["Arial", 12, [0.9, 2.2], 0.4], ["Arial", 24, [1.8, 4.2], 0.8],
  ["Courier New", 12, [1.4, 2.9], 0.5], ["Courier New", 24, [2.6, 5.9], 1.1],
  ["Times New Roman", 12, [1, 2.3], 0.4], ["Times New Roman", 24, [1.9, 4.3], 0.8]
] as const) for (const mode of ["command", "sync"] as const) for (const shaped of mode === "sync" ? [false] : [false, true]) {
  it(`matches double underline geometry: ${family} ${size}pt shaped=${shaped} ${mode}`, async () => {
    const pdf = await convert(family, size, shaped, true, "", "HiMm0123", mode), control = await convert(family, size, shaped, false, "", "HiMm0123", mode);
    assert.equal(pdf.extractText().trim(), "HiMm0123Plain");
    const page = pdf.getPage(0).evaluateDisplayList();
    assert.deepEqual(layout(pdf), layout(control));
    assert.equal(control.getPage(0).evaluateDisplayList().paths.length, 0);
    for (const glyph of page.glyphs.slice(0, 8)) {
      const middle = glyph.matrix[4] + glyph.advanceWidth / 2;
      const paths = page.paths.filter(path => { const points = path.segments.filter(s => s.kind === "move" || s.kind === "line"); return points.length === 2 && points[0]!.x <= middle && points[1]!.x >= middle; });
      assert.equal(paths.length, 2);
      // The shaped Times path currently selects Liberation Sans; decoration follows the actual face.
      const expected = shaped && family === "Times New Roman" && glyph.fontName.includes("LiberationSans") ? size === 12 ? [0.9, 2.2] : [1.8, 4.2] : offsets;
      assert.deepEqual(paths.map(path => Math.round((glyph.baselineY - (path.segments[0] as {y: number}).y) * 1000) / 1000), expected);
      for (const path of paths) { assert.equal(path.strokeWidth, width); assert.deepEqual(path.strokeColor, {r: 0, g: 0, b: 1}); }
    }
    assert.notDeepEqual(pdf.renderPageToPng(0, {scale: 1}), control.renderPageToPng(0, {scale: 1}));
  });
}

async function convert(family: string, size: number, shaped: boolean, decorated: boolean, properties = "", text = "HiMm0123", mode = "command") {
  const input = createStoredZipArchive({"word/document.xml": new TextEncoder().encode(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p>${shaped ? '<w:pPr><w:bidi/></w:pPr>' : ''}<w:r><w:rPr><w:rFonts w:ascii="${family}"/><w:sz w:val="${size * 2}"/>${properties}${decorated ? '<w:u w:val="double" w:color="0000FF"/>' : ''}</w:rPr><w:t xml:space="preserve">${text}</w:t></w:r><w:r><w:t>Plain</w:t></w:r></w:p></w:body></w:document>`)});
  if (mode === "sync") {
    const files = new Map([["/doc.docx", input]]);
    const result = runSofficeCliSync(["--convert-to", "pdf", "/doc.docx"], files);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(files.get("/doc.docx"), input);
    return PdfDocument.load(files.get("/doc.pdf")!);
  }
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/doc.docx", input);
  const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(["--convert-to", "pdf", "/doc.docx"]), signal: new AbortController().signal, stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write() {}}});
  assert.equal(result.exitCode, 0);
  assert.deepEqual(await readFuseFile(fs, "/doc.docx"), input);
  return PdfDocument.load(await readFuseFile(fs, "/doc.pdf"));
}

for (const mode of ["command", "sync"] as const) for (const shaped of mode === "sync" ? [false] : [false, true]) for (const properties of ["<w:b/>", "<w:i/>", "<w:b/><w:i/>", '<w:vertAlign w:val="superscript"/>', '<w:vertAlign w:val="subscript"/>']) {
  it(`preserves styled runs and wrapping (${properties}, shaped=${shaped}, ${mode})`, async () => {
    const text = "Styled words ".repeat(6);
    const pdf = await convert("Courier New", 24, shaped, true, properties, text, mode);
    const control = await convert("Courier New", 24, shaped, false, properties, text, mode);
    const page = pdf.getPage(0).evaluateDisplayList();
    assert.deepEqual(layout(pdf), layout(control));
    const styled = page.glyphs.slice(0, -5), reduced = properties.includes("vertAlign");
    // Recorded Writer scripts paint 24pt text at 13.9pt (58%), including decoration.
    assert.ok(styled.every(glyph => glyph.fontSize === (reduced ? 13.9 : 24)));
    assert.ok(new Set(styled.filter(glyph => glyph.unicode.trim()).map(glyph => glyph.baselineY)).size > 1);
    for (const [index, glyph] of page.glyphs.entries()) {
      if (!glyph.unicode.trim()) assert.equal(glyph.baselineY, page.glyphs[index - 1]!.baselineY, "spaces follow the script baseline");
      const middle = glyph.matrix[4] + glyph.advanceWidth / 2;
      const paths = page.paths.filter(path => { const points = path.segments.filter(s => s.kind === "move" || s.kind === "line"); return points.length === 2 && points[0]!.x <= middle && points[1]!.x >= middle && points[0]!.y < glyph.baselineY && points[0]!.y > glyph.baselineY - glyph.fontSize / 2; });
      assert.equal(paths.length, index >= page.glyphs.length - 5 ? 0 : 2);
      if (paths.length) {
        assert.deepEqual(paths.map(path => Math.round((glyph.baselineY - (path.segments[0] as {y: number}).y) * 1000) / 1000), reduced ? [1.6, 3.4] : [2.6, 5.9]);
        for (const path of paths) {
          assert.equal(path.strokeWidth, reduced ? 0.6 : 1.1);
          assert.deepEqual(path.strokeColor, {r: 0, g: 0, b: 1});
        }
      }
    }
  });
}

function layout(pdf: PdfDocument) {
  return pdf.getPage(0).evaluateDisplayList().glyphs.map(glyph => ({text: glyph.unicode, font: glyph.fontName, size: glyph.fontSize, color: glyph.color, matrix: glyph.matrix.map(value => Math.round(value * 1000) / 1000)}));
}
