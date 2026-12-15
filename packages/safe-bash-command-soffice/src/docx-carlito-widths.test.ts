import assert from "node:assert/strict";
import { it } from "node:test";
import { PdfDocument, parseTrueTypeFont } from "@poe-code/pdf-ast";
import { readZipArchiveEntries } from "@poe-code/office-package/zip-sync";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeCliSync, runSofficeFileCli } from "./index.js";
import { docxEmbeddedFont, docxFitWidth } from "./docx-pdf-font.js";
import { pptxCarlitoFontData } from "./pptx-carlito-font-data.js";
import reference from "./fixtures/docx-carlito-widths/reference.json" with {type: "json"};

const text = "AgAAAAiiiiMixAb12";
function document(family: string, size: number, style: string, content = text, right = 1080) {
  const paragraph = `<w:p><w:pPr><w:spacing w:line="240" w:lineRule="auto" w:before="0" w:after="0"/></w:pPr><w:r><w:rPr><w:rFonts w:ascii="${family}" w:hAnsi="${family}"/><w:sz w:val="${size * 2}"/><w:kern w:val="0"/>${style.includes("bold") ? "<w:b/>" : ""}${style.includes("italic") ? "<w:i/>" : ""}</w:rPr><w:t>${content}</w:t></w:r></w:p>`;
  return createStoredZipArchive({"word/document.xml": new TextEncoder().encode(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${paragraph.repeat(3)}<w:sectPr><w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:top="1080" w:bottom="1080" w:left="1080" w:right="${right}"/></w:sectPr></w:body></w:document>`)});
}
async function convert(input: Uint8Array, route: "sync" | "async" | "file" | "command") {
  const original = input.slice(), files = new Map([["/input.docx", input]]), fs = createMemoryFuseFileSystem();
  const args = ["--headless", "--convert-to", "pdf", "/input.docx"];
  let stderr = "";
  const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {stderr += new TextDecoder().decode(bytes);}}};
  try {
    await writeFuseFile(fs, "/input.docx", input);
    const result = route === "sync" ? runSofficeCliSync(args, files) : route === "async" ? await runSofficeCli(args, files)
      : route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...io})
      : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args),
        signal: new AbortController().signal, stdin: toByteSource(""), ...io});
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
    assert.deepEqual(files.get("/input.docx"), original);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
    const pdf = PdfDocument.load(route === "sync" || route === "async" ? files.get("/input.pdf")! : await readFuseFile(fs, "/input.pdf"));
    assert.equal(pdf.pageCount, 1);
    const page = pdf.getPage(0);
    assert.equal(page.width, 612); assert.equal(page.height, 792);
    return page.evaluateDisplayList().glyphs;
  } finally {await fs.destroy();}
}

// Recorded @matbee/libreoffice-converter 2.7.2 WASM, wrapper
// b72a3d584bc28c5111afafcf25def7a24fb5fcb0. Widths are read from its PDF
// font dictionaries; relative X is independently recorded from its glyphs.
// Calibri and Carlito select the same bundled face. Each size records
// [first baseline from page top, line pitch], shared by all four styles.
const baselines: Record<number, [number, number]> = {8: [61.75, 9.75], 11: [64.7, 13.45], 12: [65.65, 14.65], 18: [71.5, 22], 24: [77.3, 29.3]};
for (const route of ["sync", "command", "async", "file"] as const)
for (const family of ["Calibri", "Carlito"])
for (const sample of reference.positions)
if (route === "sync" || route === "command" || sample.size === 8 && sample.style === "regular")
it(`matches ${family} ${sample.size}pt ${sample.style} PDF widths and positions (${route})`, async () => {
  const glyphs = await convert(document(family, sample.size, sample.style), route);
  assert.equal(glyphs.map(g => g.unicode).join(""), text.repeat(3));
  assert.equal(new Set(glyphs.map(g => g.baselineY)).size, 3);
  const [first, pitch] = baselines[sample.size]!;
  const widths: Record<string, number> = reference.widths[sample.style as keyof typeof reference.widths];
  for (let line = 0; line < 3; line++) {
    const actual = glyphs.slice(line * text.length, (line + 1) * text.length);
    assert.equal(actual[0]!.matrix[4], 54.1);
    for (const [index, glyph] of actual.entries()) {
      assert.equal(glyph.fontName.toLowerCase(), `carlito-${sample.style}`);
      assert.equal(glyph.fontSize, sample.size);
      assert.ok(Math.abs(792 - glyph.baselineY - first - line * pitch) < 0.0001);
      assert.ok(Math.abs(glyph.advanceWidth * 1000 / sample.size - widths[glyph.unicode]!) < 0.000001,
        `${glyph.unicode}: PDF width ${glyph.advanceWidth * 1000 / sample.size}, expected ${widths[glyph.unicode]}`);
      assert.ok(Math.abs(glyph.matrix[4] - actual[0]!.matrix[4] - sample.x[index]!) < 0.0001,
        `glyph ${index}: relative X ${glyph.matrix[4] - actual[0]!.matrix[4]}, recorded ${sample.x[index]}`);
    }
  }
});

for (const style of ["Regular", "Bold", "Italic", "BoldItalic"] as const)
it(`preserves original Carlito ${style} layout and shaping advances`, () => {
  const bytes = readZipArchiveEntries(Uint8Array.from(atob(pptxCarlitoFontData[style].zip), char => char.charCodeAt(0))).get("font.ttf")!;
  const original = parseTrueTypeFont(bytes), layout = docxEmbeddedFont(style, "Carlito");
  const paint = docxEmbeddedFont(style, "Carlito", true);
  assert.notEqual(paint, layout);
  assert.deepEqual(paint.bytes, original.bytes);
  for (const char of text) {
    const cp = char.codePointAt(0)!, gid = original.getGlyphId(cp);
    assert.equal(layout.getAdvanceWidthUnits(gid), original.getAdvanceWidthUnits(gid));
    assert.equal(layout.getAdvanceWidth1000(cp), original.getAdvanceWidth1000(cp));
  }
  for (const size of [8, 11, 12, 18, 24]) {
    const expected = [...text].reduce((width, char) => width + original.getAdvanceWidthUnits(original.getGlyphId(char.codePointAt(0)!)) * size / original.unitsPerEm, 0);
    assert.equal(docxFitWidth(text, size, style.includes("Bold"), style.includes("Italic"), "Carlito"), expected);
  }
});

it("preserves Carlito wrapping and glyph positions across ordinary gaps in both renderers", async () => {
  const input = document("Calibri", 8, "regular", Array(3).fill(text).join(" "), 8360);
  const sync = (await convert(input, "sync")).filter(glyph => glyph.unicode !== " ");
  const retained = (await convert(input, "command")).filter(glyph => glyph.unicode !== " ");
  assert.equal(sync.map(glyph => glyph.unicode).join(""), text.repeat(9));
  assert.equal(new Set(sync.map(glyph => glyph.baselineY)).size, 6);
  assert.equal(retained.length, sync.length);
  for (const [index, glyph] of retained.entries()) {
    const expected = sync[index]!;
    assert.equal(glyph.unicode, expected.unicode);
    assert.equal(glyph.fontName, expected.fontName);
    assert.equal(glyph.fontSize, expected.fontSize);
    assert.equal(glyph.advanceWidth, expected.advanceWidth);
    glyph.matrix.forEach((value, axis) => assert.ok(Math.abs(value - expected.matrix[axis]!) < 0.0001,
      `glyph ${index} matrix ${axis}: ${value}, sync ${expected.matrix[axis]}`));
  }
});
