import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, runSofficeCliSync} from "./index.js";
import {docxEmbeddedFont, docxPdfFont} from "./docx-pdf-font.js";
import reference from "./fixtures/word-figure-space/metrics.json" with {type: "json"};

// Recorded Matbee 2.7.2 / LibreOffice WASM, wrapper b72a3d584bc28c5111afafcf25def7a24fb5fcb0.
// Inputs include the original ODTs and independently WASM-exported DOCX files.
// Source packet SHA256: a684e6fd034f194d361c1d6a1815cead69929037695f602d67ccda4728755a6b.
for (const sample of reference) it(`preserves figure-space text and selected-font metrics: ${sample.name}`, async () => {
  const input = new Uint8Array(await readFile(new URL(`./fixtures/word-figure-space/${sample.name}`, import.meta.url)));
  const bytes = await convert(input, sample.name);
  const pdf = PdfDocument.load(bytes), page = pdf.getPage(0);
  assert.equal(pdf.pageCount, 1);
  assert.deepEqual(page.getMediaBox(), [0, 0, 612, 792]);
  const glyphs = page.evaluateDisplayList().glyphs;
  assert.equal(glyphs.map(g => g.unicode).join(""), "A\u2007B");
  for (const [i, glyph] of glyphs.entries()) {
    const expected = sample.glyphs[i]!;
    assert.equal(glyph.fontName.split("+").at(-1), expected.font);
    assert.equal(glyph.fontSize, expected.size);
    assert.ok(Math.abs(glyph.baselineY - expected.y) < 0.001);
    for (const [channel, value] of Object.entries({r: 0x34 / 255, g: 0x66 / 255, b: 0xa3 / 255}))
      assert.ok(Math.abs(glyph.color[channel as "r" | "g" | "b"] - value) < 0.00001);
  }
  // Direct ODT has an accepted 0.1pt origin difference; ordinary letter metrics
  // also differ between Standard 14 and embedded fonts. Isolate the blank advance.
  const blank = glyphs[1]!, expected = sample.glyphs[1]!;
  assert.ok(Math.abs(glyphs[0]!.matrix[4] - sample.glyphs[0]!.x) <= 0.101);
  assert.ok(Math.abs(blank.advanceWidth - expected.width) < 0.001);
  assert.ok(Math.abs(glyphs[2]!.matrix[4] - blank.matrix[4] - expected.width) < 0.001);
});

it("shares figure-space conversion with the synchronous API", async () => {
  const input = new Uint8Array(await readFile(new URL("./fixtures/word-figure-space/Arial-24.docx", import.meta.url)));
  const original = input.slice(), files = new Map([["/input.docx", input]]);
  const result = runSofficeCliSync(["--convert-to", "pdf", "/input.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(input, original);
  const glyphs = PdfDocument.load(files.get("/input.pdf")!).getPage(0).evaluateDisplayList().glyphs;
  assert.equal(glyphs.map(g => g.unicode).join(""), "A\u2007B");
  assert.ok(Math.abs(glyphs[1]!.advanceWidth - 13.344) < 0.001);
});

it("uses the selected digit width and a blank outline when Caladea lacks a figure space", () => {
  const base = docxEmbeddedFont("Regular", "Caladea");
  assert.equal(base.getGlyphId(0x2007), 0);
  const font = docxPdfFont("\u2007", false, false, "Caladea");
  assert.ok(typeof font !== "string");
  assert.equal(font.bytes, base.bytes);
  assert.equal(font.getGlyphId(0x2007), base.getGlyphId(32));
  assert.equal(font.getAdvanceWidth1000(0x2007), base.getAdvanceWidth1000(48));
  assert.equal(font.encodeTextToCidHex("\u2007").usedGlyphs.get(base.getGlyphId(32)), "\u2007");
  const input = createStoredZipArchive({"word/document.xml": new TextEncoder().encode('<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:rPr><w:rFonts w:ascii="Caladea"/><w:sz w:val="48"/></w:rPr><w:t xml:space="preserve">A \u2007B</w:t></w:r></w:p></w:body></w:document>')});
  const files = new Map([["/input.docx", input]]);
  const result = runSofficeCliSync(["--convert-to", "pdf", "/input.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  const glyphs = PdfDocument.load(files.get("/input.pdf")!).getPage(0).evaluateDisplayList().glyphs;
  assert.equal(glyphs.map(g => g.unicode).join(""), "A \u2007B");
  assert.equal(glyphs[2]!.fontName.split("+").at(-1), base.postScriptName);
  assert.ok(Math.abs(glyphs[2]!.advanceWidth - base.getAdvanceWidth1000(48) * 24 / 1000) < 0.001);
  assert.notEqual(glyphs[1]!.advanceWidth, glyphs[2]!.advanceWidth);
});

for (const route of ["command", "sync"])
it(`keeps figure space nonbreaking at a narrow line boundary (${route})`, async () => {
  const input = createStoredZipArchive({"word/document.xml": new TextEncoder().encode('<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:rPr><w:rFonts w:ascii="Courier New" w:hAnsi="Courier New"/><w:sz w:val="24"/></w:rPr><w:t xml:space="preserve">X AA\u2007BB</w:t></w:r></w:p><w:sectPr><w:pgSz w:w="2960" w:h="15840"/><w:pgMar w:left="1080" w:right="1080"/></w:sectPr></w:body></w:document>')});
  const files = new Map([["/input.docx", input]]);
  if (route === "sync") {
    const result = runSofficeCliSync(["--convert-to", "pdf", "/input.docx"], files);
    assert.equal(result.exitCode, 0, result.stderr);
  }
  const bytes = route === "sync" ? files.get("/input.pdf")! : await convert(input, "input.docx");
  const lines = new Map<number, string>();
  for (const glyph of PdfDocument.load(bytes).getPage(0).evaluateDisplayList().glyphs)
    lines.set(glyph.baselineY, (lines.get(glyph.baselineY) ?? "") + glyph.unicode);
  assert.deepEqual([...lines.values()].map(line => line.trim()), ["X", "AA\u2007BB"]);
});

it("keeps the source and existing PDF on a figure-space output limit", async () => {
  const input = new Uint8Array(await readFile(new URL("./fixtures/word-figure-space/Arial-24.docx", import.meta.url)));
  await convert(input, "Arial-24.docx", true);
});

async function convert(input: Uint8Array, name: string, limited = false) {
  const fs = createMemoryFuseFileSystem(), original = input.slice(), previous = Uint8Array.of(1, 2, 3);
  const source = `/${name}`, target = `/${name.slice(0, name.lastIndexOf("."))}.pdf`;
  try {
    await writeFuseFile(fs, source, input);
    await writeFuseFile(fs, target, previous);
    let stderr = "";
    const operation = async () => createSofficeCommand({limits: limited ? {maxOutputBytes: 1000} : {}}).execute({
      command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(["--headless", "--convert-to", "pdf", source]),
      signal: new AbortController().signal, stdin: toByteSource(""), stdout: {async write() {}},
      stderr: {async write(bytes: Uint8Array) {stderr += new TextDecoder().decode(bytes);}}
    });
    if (limited) await assert.rejects(operation, /limit/i);
    else assert.equal((await operation()).exitCode, 0, stderr);
    assert.deepEqual(input, original);
    assert.deepEqual(await readFuseFile(fs, source), original);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), [source.slice(1), target.slice(1)].sort());
    const output = await readFuseFile(fs, target);
    if (limited) assert.deepEqual(output, previous);
    return output;
  } finally {await fs.destroy();}
}
