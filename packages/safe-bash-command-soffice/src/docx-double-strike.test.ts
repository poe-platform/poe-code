import assert from "node:assert/strict";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeCliSync } from "./index.js";

// Recorded LibreOffice WASM 24.8 PDF stroke centers above the glyph baseline.
for (const [family, size, offsets, width] of [
  ["Arial", 12, [3.5, 2.2], 0.4], ["Arial", 24, [7.1, 4.7], 0.8],
  ["Courier New", 12, [3.3, 1.8], 0.5], ["Courier New", 24, [6.7, 3.4], 1.1],
  ["Times New Roman", 12, [3.5, 2.2], 0.4], ["Times New Roman", 24, [7, 4.6], 0.8]
] as const) for (const mode of ["command", "sync"] as const) for (const shaped of mode === "sync" ? [false] : [false, true]) {
  it(`matches double strike geometry: ${family} ${size}pt shaped=${shaped} ${mode}`, async () => {
    const pdf = await convert(family, size, shaped, true, "", "HiMm0123", mode), control = await convert(family, size, shaped, false, "", "HiMm0123", mode);
    assert.equal(pdf.extractText().trim(), "HiMm0123Plain");
    const page = pdf.getPage(0).evaluateDisplayList();
    assert.deepEqual(layout(pdf), layout(control));
    assert.equal(control.getPage(0).evaluateDisplayList().paths.length, 0);
    for (const glyph of page.glyphs.slice(0, 8)) {
      const middle = glyph.matrix[4] + glyph.advanceWidth / 2;
      const paths = page.paths.filter(path => { const points = path.segments.filter(s => s.kind === "move" || s.kind === "line"); return points.length === 2 && points[0]!.x <= middle && points[1]!.x >= middle; });
      assert.equal(paths.length, 2);
      assert.deepEqual(paths.map(path => Math.round(((path.segments[0] as {y: number}).y - glyph.baselineY) * 1000) / 1000), offsets);
      for (const path of paths) { assert.equal(path.strokeWidth, width); assert.deepEqual(path.strokeColor, {r: 0, g: 0, b: 1}); }
    }
  });
}

async function convert(family: string, size: number, shaped: boolean, decorated: boolean, properties = "", text = "HiMm0123", mode = "command") {
  const input = createStoredZipArchive({"word/document.xml": new TextEncoder().encode(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p>${shaped ? '<w:pPr><w:bidi/></w:pPr>' : ''}<w:r><w:rPr><w:rFonts w:ascii="${family}"/><w:sz w:val="${size * 2}"/><w:color w:val="0000FF"/>${properties}${decorated ? '<w:dstrike/>' : ''}</w:rPr><w:t xml:space="preserve">${text}</w:t></w:r><w:r><w:t>Plain</w:t></w:r></w:p></w:body></w:document>`)});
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
      const paths = page.paths.filter(path => { const points = path.segments.filter(s => s.kind === "move" || s.kind === "line"); return points.length === 2 && points[0]!.x <= middle && points[1]!.x >= middle && points[0]!.y > glyph.baselineY && points[0]!.y < glyph.baselineY + glyph.fontSize / 2; });
      // Buffered wrapping retains the separator glyph for extraction, after
      // the decorated portion has ended at the last visible character.
      const wrappedSpace = mode === "sync" && !glyph.unicode.trim() && page.glyphs[index + 1]!.matrix[4] < glyph.matrix[4] && page.glyphs[index + 1]?.baselineY !== glyph.baselineY;
      assert.equal(paths.length, index >= page.glyphs.length - 5 || wrappedSpace ? 0 : 2);
      if (paths.length) {
        assert.deepEqual(paths.map(path => Math.round(((path.segments[0] as {y: number}).y - glyph.baselineY) * 1000) / 1000), reduced ? [3.8, 2] : [6.7, 3.4]);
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

for (const shaped of [false, true]) for (const bold of [false, true]) for (const italic of [false, true]) {
  it(`uses selected OpenType double-strike metrics (bold=${bold}, italic=${italic}, shaped=${shaped})`, async () => {
    const pdf = await convert("Cambria", 24, shaped, true, `${bold ? "<w:b/>" : ""}${italic ? "<w:i/>" : ""}`, "Face");
    const page = pdf.getPage(0).evaluateDisplayList();
    // cros-extra Caladea has 1000 units/em: regular/italic strike size 57,
    // position 280; bold/bold-italic size 76, position 290. Writer's 720 dpi
    // stroke centers include half-width and advance the second by three widths.
    const offsets = bold ? [7.3, 3.4] : [6.9, 3.9];
    assert.equal(page.paths.length, shaped ? 8 : 2);
    for (const [index, path] of page.paths.entries()) {
      assert.equal(path.strokeWidth, bold ? 1.3 : 1);
      const point = path.segments[0]!;
      assert.ok("y" in point);
      assert.ok(Math.abs(point.y - page.glyphs[0]!.baselineY - offsets[index % 2]!) < 0.001);
    }
  });
}

it("uses the resolved Arabic fallback face for double strikes", async () => {
  const pdf = await convert("Courier New", 12, true, true, "", "مرحبا");
  const page = pdf.getPage(0).evaluateDisplayList();
  const glyphs = page.glyphs.filter(glyph => glyph.fontName.includes("DejaVu"));
  assert.ok(glyphs.length > 0);
  assert.equal(page.paths.length, glyphs.length * 2);
  // DejaVu Sans Mono: strike position 530, size 102, units/em 2048.
  for (const [index, path] of page.paths.entries()) {
    assert.equal(path.strokeWidth, 0.4);
    const point = path.segments[0]!;
    assert.ok("y" in point);
    assert.ok(Math.abs(point.y - glyphs[0]!.baselineY - [3.2, 2][index % 2]!) < 0.001);
  }
});
