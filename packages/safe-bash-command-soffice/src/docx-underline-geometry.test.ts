import assert from "node:assert/strict";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive } from "./index.js";

const run = (text: string, properties = "") => `<w:r><w:rPr>${properties}</w:rPr><w:t xml:space="preserve">${text}</w:t></w:r>`;
async function convert(body: string) {
  const input = createStoredZipArchive({"word/document.xml": new TextEncoder().encode(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${body}</w:body></w:document>`)});
  const original = input.slice(), fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/input.docx", input);
  let stderr = "";
  const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
    ...createCommandArguments(["--headless", "--convert-to", "pdf", "/input.docx"]),
    signal: new AbortController().signal, stdin: toByteSource(""), stdout: {async write() {}},
    stderr: {async write(bytes) { stderr += new TextDecoder().decode(bytes); }}
  });
  assert.equal(result.exitCode, 0, stderr);
  assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
  return PdfDocument.load(await readFuseFile(fs, "/input.pdf")).getPage(0).evaluateDisplayList();
}

// Recorded LibreOffice WASM 24.8.8.0.0 vector geometry, relative to each
// output's baseline. PDF stroke widths and relative offsets have 0.1pt precision.
const reference = [
  ["Arial", 12, 1.3, 0.6], ["Arial", 24, 2.6, 1.3],
  ["Courier New", 12, 1.9, 0.8], ["Courier New", 24, 3.7, 1.7],
  ["Times New Roman", 12, 1.4, 0.7], ["Times New Roman", 24, 2.7, 1.3]
] as const;
for (const shaped of [false, true]) for (const [family, size, offset, width] of reference)
it(`matches single underline geometry for ${family} ${size}pt (shaped=${shaped})`, async () => {
  const properties = `<w:rFonts w:ascii="${family}"/><w:sz w:val="${size * 2}"/>`;
  const body = (underline: boolean) => `<w:p>${shaped ? '<w:pPr><w:bidi/></w:pPr>' : ""}${run("HiMm0123", properties + (underline ? '<w:u w:val="single"/>' : ""))}</w:p>`;
  const actual = await convert(body(true)), plain = await convert(body(false));
  assert.equal(plain.paths.length, 0);
  assert.deepEqual(actual.glyphs, plain.glyphs, "underline must preserve text, font, size and placement");
  assert.equal(actual.glyphs.map(g => g.unicode).join(""), "HiMm0123");
  assert.ok(actual.paths.length > 0);
  for (const path of actual.paths) {
    const [start, end] = path.segments;
    assert.ok(start?.kind === "move" && end?.kind === "line");
    assert.equal(start.y, end.y);
    assert.ok(Math.abs(actual.glyphs[0]!.baselineY - start.y - offset) < 0.001, `offset ${actual.glyphs[0]!.baselineY - start.y}, expected ${offset}`);
    assert.equal(path.strokeWidth, width);
  }
});

for (const shaped of [false, true]) it(`keeps selected-face single underlines scoped through wrapping and scripts (shaped=${shaped})`, async () => {
  const properties = '<w:rFonts w:ascii="Calibri"/><w:sz w:val="48"/><w:color w:val="0000FF"/>';
  const paragraph = (underline: boolean) => `<w:p>${shaped ? '<w:pPr><w:bidi/></w:pPr>' : ""}${run("plain ", properties)}${[
    ["X ".repeat(36), ""], ["Y", "<w:b/>"], ["Z", "<w:i/>"], ["B", "<w:b/><w:i/>"],
    ["U", '<w:vertAlign w:val="superscript"/>'], ["D", '<w:vertAlign w:val="subscript"/>']
  ].map(([text, style]) => run(text!, properties + style + (underline ? '<w:u w:val="single" w:color="FF0000"/>' : ""))).join("")}${run(" end", properties)}</w:p>`;
  const actual = await convert(paragraph(true)), plain = await convert(paragraph(false));
  const layout = (display: typeof actual) => display.glyphs.map(g => ({text: g.unicode, font: g.fontName, size: g.fontSize, color: g.color, matrix: g.matrix.map(n => Math.round(n * 1e6) / 1e6)}));
  assert.deepEqual(layout(actual), layout(plain));
  assert.equal(plain.paths.length, 0);
  assert.ok(new Set(actual.glyphs.map(g => g.baselineY)).size > 2);
  // Carlito uses post metrics rather than the Liberation fallback. Its four
  // faces share top=-103 and thickness=194 at 2048 units per em;
  // Writer scales 24pt scripts to 13.9pt before rounding the underline metrics.
  const expected = {X: [2.4, 2.3], Y: [2.4, 2.3], Z: [2.4, 2.3], B: [2.4, 2.3], U: [1.4, 1.4], D: [1.4, 1.4]};
  for (const glyph of actual.glyphs) {
    if (glyph.unicode === " ") continue;
    const middle = glyph.matrix[4] + glyph.advanceWidth / 2;
    const lines = actual.paths.filter(path => {
      const [start, end] = path.segments;
      return start?.kind === "move" && end?.kind === "line" && start.x <= middle && end.x >= middle && start.y < glyph.baselineY && start.y > glyph.baselineY - glyph.fontSize / 4;
    });
    const geometry = expected[glyph.unicode as keyof typeof expected];
    assert.equal(lines.length, geometry ? 1 : 0, glyph.unicode);
    if (!geometry) continue;
    const path = lines[0]!, start = path.segments[0]!;
    assert.ok(start.kind === "move");
    assert.deepEqual(path.strokeColor, {r: 1, g: 0, b: 0});
    assert.ok(Math.abs(glyph.baselineY - start.y - geometry[0]!) < 0.001, `${glyph.unicode} offset ${glyph.baselineY - start.y}`);
    assert.equal(path.strokeWidth, geometry[1], glyph.unicode);
  }
});
