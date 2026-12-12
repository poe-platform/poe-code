import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive } from "./index.js";

async function convert(input: Uint8Array) {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.odp", input);
    let diagnostic = "";
    const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(["--headless", "--convert-to", "pdf", "/input.odp"]), signal: new AbortController().signal,
      stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write(bytes) { diagnostic += new TextDecoder().decode(bytes); }}});
    assert.equal(result.exitCode, 0, diagnostic);
    assert.deepEqual(await readFuseFile(fs, "/input.odp"), input);
    return PdfDocument.load(await readFuseFile(fs, "/input.pdf"));
  } finally { await fs.destroy(); }
}
it("matches the reference frame origin and its 144/72 point translation", async () => {
  const origins = [];
  for (const name of ["explicit18", "shifted18"]) {
    const pdf = await convert(new Uint8Array(await readFile(new URL(`./fixtures/odp-position-${name}.odp`, import.meta.url))));
    assert.deepEqual(pdf.extractPages().map(p => [p.width, p.height]), [[720, 540]]);
    const glyphs = pdf.getPage(0).evaluateDisplayList().glyphs;
    assert.equal(glyphs.map(g => g.unicode).join(""), "SLIDE 1 marker");
    assert.ok(glyphs.every(g => g.fontSize === 18));
    origins.push([glyphs[0]!.matrix[4], 540 - glyphs[0]!.baselineY]);
  }
  assert.ok(Math.abs(origins[0]![0]! - 79.087) < 0.1);
  assert.ok(Math.abs(origins[0]![1]! - 91.871) < 0.1);
  assert.ok(Math.abs(origins[1]![0]! - origins[0]![0]! - 144) < 0.001);
  assert.ok(Math.abs(origins[1]![1]! - origins[0]![1]! - 72) < 0.001);
});

it("wraps independent frames, continues paragraphs and preserves slide order and styles", async () => {
  const encode = (s: string) => new TextEncoder().encode(s);
  const ns = 'xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:draw="urn:oasis:names:tc:opendocument:xmlns:drawing:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0" xmlns:svg="urn:oasis:names:tc:opendocument:xmlns:svg-compatible:1.0"';
  const frame = (x: number, y: number, text: string) => `<draw:frame draw:style-name="Inset" svg:x="${x}pt" svg:y="${y}pt" svg:width="80pt" svg:height="100pt"><draw:text-box>${text}</draw:text-box></draw:frame>`;
  const pdf = await convert(createStoredZipArchive({"content.xml": encode(`<office:document-content ${ns}><office:automatic-styles><style:style style:name="Inset" style:family="graphic" style:parent-style-name="Parent"/><style:style style:name="Parent" style:family="graphic"><style:graphic-properties fo:padding="4pt"/></style:style><style:style style:name="Bold" style:family="paragraph"><style:text-properties fo:font-size="18pt" fo:font-weight="bold"/></style:style></office:automatic-styles><office:body><office:presentation><draw:page>${frame(72, 72, '<text:p text:style-name="Bold">Alpha beta gamma</text:p><text:p>Next</text:p>')}${frame(300, 200, '<text:p>Other</text:p>')}${frame(300, 760, '<text:p>Edge</text:p>')}</draw:page><draw:page>${frame(100, 120, '<text:p>Last</text:p>')}</draw:page></office:presentation></office:body></office:document-content>`)}));
  assert.equal(pdf.extractPages().length, 2);
  const glyphs = pdf.getPage(0).evaluateDisplayList().glyphs;
  const alpha = glyphs.find(g => g.unicode === "A")!, other = glyphs.find(g => g.unicode === "O")!;
  assert.equal(alpha.matrix[4], 76);
  assert.equal(other.matrix[4], 304);
  assert.ok(glyphs.find(g => g.unicode === "E")!.baselineY < 28);
  assert.equal(alpha.fontSize, 18);
  assert.equal(alpha.fontName, "Helvetica-Bold");
  assert.ok(new Set(glyphs.filter(g => g.fontName === "Helvetica-Bold").map(g => g.baselineY)).size >= 3);
  assert.ok(glyphs.find(g => g.unicode === "N")!.baselineY < alpha.baselineY - 40);
  assert.ok(glyphs.filter(g => g.fontName === "Helvetica-Bold").every(g => g.matrix[4] >= 76 && g.matrix[4] < 148));
  assert.equal(pdf.getPage(1).evaluateDisplayList().glyphs.map(g => g.unicode).join(""), "Last");
});

it("applies the recorded ODP text translation without changing its size or orientation", async () => {
  for (const [name, x] of [["control", 79.087], ["translated", 223.087]] as const) {
    const pdf = await convert(new Uint8Array(await readFile(new URL(`./fixtures/odp-translation/${name}.odp`, import.meta.url))));
    assert.deepEqual(pdf.extractPages().map(page => [page.width, page.height]), [[720, 540]]);
    const glyphs = pdf.getPage(0).evaluateDisplayList().glyphs;
    assert.equal(glyphs.map(glyph => glyph.unicode).join(""), "MARKER");
    // Recorded LibreOffice WASM origins; the existing baseline difference is under 0.04pt.
    assert.ok(Math.abs(glyphs[0]!.matrix[4] - x) < 0.01);
    assert.ok(Math.abs(540 - glyphs[0]!.baselineY - 91.871) < 0.04);
    assert.ok(glyphs.every(glyph => glyph.fontSize === 18 && glyph.matrix[1] === 0 && glyph.matrix[2] === 0));
  }
});

for (const [position, transform, x, y] of [
  ["", "rotate (0) translate (3in 1in)", 216, 72],
  ['svg:x="1in" svg:y="2in"', "translate(2.54cm -25.4mm)", 144, 72],
  ['svg:x="3in" svg:y="2in"', "translate(-6pc, +12pt)", 144, 156],
  ['svg:x="1in" svg:y="1in"', "translate(12pt) translate(-4pt 6pt)", 80, 78],
  ['svg:x="1in" svg:y="1in"', "translate(  2.54cm&#x9;,&#xA;-25.4mm  )", 144, 0],
  ["", "translate(-12pt -24pt)", -12, -24]
] as const) it(`matches direct frame placement for ${position} ${transform}`, async () => {
  const frame = (attributes: string) => `<draw:frame ${attributes} svg:width="80pt" svg:height="100pt"><draw:text-box><text:p>Alpha beta gamma</text:p><text:p>Next</text:p></draw:text-box></draw:frame>`;
  const pdf = await convert(createStoredZipArchive({"content.xml": new TextEncoder().encode(
    `<office:document-content xmlns:office="office" xmlns:draw="draw" xmlns:svg="svg" xmlns:text="text"><office:body><office:presentation><draw:page>${frame(`${position} draw:transform="${transform}"`)}</draw:page><draw:page>${frame(`svg:x="${x}pt" svg:y="${y}pt"`)}</draw:page></office:presentation></office:body></office:document-content>`
  )}));
  assert.equal(pdf.pageCount, 2);
  const actual = pdf.getPage(0).evaluateDisplayList().glyphs;
  const expected = pdf.getPage(1).evaluateDisplayList().glyphs;
  assert.ok(actual.length > 0);
  assert.ok(new Set(actual.map(glyph => glyph.baselineY)).size > 1);
  assert.deepEqual(actual.map(({unicode, matrix, fontSize, fontName}) => ({unicode, matrix, fontSize, fontName})),
    expected.map(({unicode, matrix, fontSize, fontName}) => ({unicode, matrix, fontSize, fontName})),
    "translation preserves every glyph, line break, size and orientation");
});
