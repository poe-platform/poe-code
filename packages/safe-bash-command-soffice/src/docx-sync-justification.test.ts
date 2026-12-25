import assert from "node:assert/strict";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, runSofficeCliSync} from "./index.js";
import {drawDocxBidiLine} from "./docx-bidi-pdf.js";
import {docxBidiText} from "./docx-bidi.js";
import references from "./fixtures/docx-sync-justification.json" with {type: "json"};

const encode = (value: string) => new TextEncoder().encode(value);
function document(family: string, mode: string, settings = "", final = false) {
  return createStoredZipArchive({
    "[Content_Types].xml": encode('<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>'),
    "_rels/.rels": encode('<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>'),
    "word/document.xml": encode(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:pPr><w:jc w:val="${mode === "left" ? "left" : "both"}"/></w:pPr><w:r><w:rPr><w:rFonts w:ascii="${family}" w:hAnsi="${family}"/><w:sz w:val="24"/><w:kern w:val="${mode === "both-off" ? 0 : 2}"/></w:rPr><w:t>aa aa aa aa aa aa</w:t>${final ? "" : "<w:br/><w:t>Tail</w:t>"}</w:r></w:p><w:sectPr><w:pgSz w:w="6720" w:h="15840"/><w:pgMar w:left="1440" w:right="1440" w:top="1440" w:bottom="1440"/></w:sectPr></w:body></w:document>`),
    "word/settings.xml": encode(`<w:settings xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:compat>${settings}</w:compat></w:settings>`)
  });
}
async function convert(input: Uint8Array, route: "sync" | "command") {
  const original = input.slice(), args = ["--headless", "--convert-to", "pdf", "--outdir", "/output", "/input.docx"];
  let bytes: Uint8Array;
  if (route === "sync") {
    const files = new Map([["/input.docx", input]]), result = runSofficeCliSync(args, files);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(files.get("/input.docx"), original);
    bytes = files.get("/output/input.pdf")!;
  } else {
    const fs = createMemoryFuseFileSystem();
    try {
      await writeFuseFile(fs, "/input.docx", input);
      let stderr = "";
      const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
        ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""),
        stdout: {async write() {}}, stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}});
      assert.equal(result.exitCode, 0, stderr);
      assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
      bytes = await readFuseFile(fs, "/output/input.pdf");
    } finally { await fs.destroy(); }
  }
  const pdf = PdfDocument.load(bytes);
  assert.equal(pdf.pageCount, 1);
  return pdf.getPage(0).evaluateDisplayList().glyphs.filter(glyph => glyph.unicode.trim());
}

// Actual LibreOfficeDev 24.8.8.0.0 WASM, @matbee/libreoffice-converter 2.7.2,
// wrapper b72a3d584bc28c5111afafcf25def7a24fb5fcb0. Nonspace get_texttrace
// origins avoid rawdict's inferred spaces. Tail includes the real Arial Ta pair.
for (const route of ["sync", "command"] as const) for (const sample of references)
it(`matches recorded ${sample.family} ${sample.mode} justification (${route})`, async () => {
  const glyphs = await convert(document(sample.family, sample.mode), route);
  assert.equal(glyphs.map(g => g.unicode).join(""), "aaaaaaaaaaaaTail");
  for (const [index, glyph] of glyphs.entries()) {
    // The retained Courier kerning-on command has a separate 0.012pt residual.
    const tolerance = route === "command" && sample.family === "Courier New" && sample.mode === "both" ? 0.013 : 0.001;
    assert.ok(Math.abs(glyph.matrix[4] - sample.x[index]!) < tolerance, `glyph ${index}: x=${glyph.matrix[4]}, expected ${sample.x[index]}`);
    assert.ok(Math.abs(glyph.baselineY - (792 - sample.y[index < 12 ? 0 : 1]!)) < 0.001);
  }
});

for (const family of ["Courier New", "Arial"]) for (const final of [false, true])
it(`does not expand ${family} ${final ? "final lines" : "disabled manual breaks"}`, async () => {
  const glyphs = await convert(document(family, "both", final ? "" : "<w:doNotExpandShiftReturn/>", final), "sync");
  const left = references.find(sample => sample.family === family && sample.mode === "left")!;
  assert.equal(glyphs.map(g => g.unicode).join(""), final ? "aaaaaaaaaaaa" : "aaaaaaaaaaaaTail");
  glyphs.forEach((glyph, index) => assert.ok(Math.abs(glyph.matrix[4] - left.x[index]!) < 0.001));
});

it("expands shaped decoration bounds and inline objects without changing glyphs or pair advances", () => {
  const text = "Ta aa \ufffc \ufffc Tail", controller = new AbortController();
  const base = {bold: false, italic: false, size: 12, fontFamily: "Arial" as const, autoKerning: true};
  const styles = [
    {...base, start: 0, length: 6, color: "FF0000", border: {width: 0.5, space: 1, color: "FF0000"}},
    {...base, start: 6, length: 3, image: {width: 16, height: 8}},
    {...base, start: 9, length: 1},
    {...base, start: 10, length: 3, math: {width: 1, ascent: 0.8, descent: 0.2, display: false, runs: [], bars: []}},
    {...base, start: 13, length: 5, color: "0000FF"}
  ];
  const paragraph = docxBidiText(text, styles, false, controller.signal, "ltr", undefined, true, false, false, true)!;
  const plain = paragraph.line(0, encode(text).length), expanded = paragraph.line(0, encode(text).length, Infinity, undefined, 8);
  const extra = expanded.glyphs.find(g => g.unicode === " ")!.advance - plain.glyphs.find(g => g.unicode === " ")!.advance;
  assert.ok(extra > 7.9 && extra <= 8.05);
  assert.equal(expanded.images[0]!.x - plain.images[0]!.x, 2 * extra);
  assert.equal(expanded.equations[0]!.x - plain.equations[0]!.x, 3 * extra);
  assert.equal(expanded.borders[0]!.left, plain.borders[0]!.left);
  assert.ok(Math.abs(expanded.borders[0]!.right - plain.borders[0]!.right - 2 * extra) < 1e-9);
  assert.ok(Math.abs(expanded.anchor(encode(text).length) - plain.anchor(encode(text).length) - 4 * extra) < 1e-9);
  assert.equal(expanded.text, plain.text);
  for (const [index, glyph] of expanded.glyphs.entries()) {
    const before = plain.glyphs[index]!;
    assert.equal(glyph.id, before.id);
    assert.equal(glyph.font, before.font);
    assert.equal(glyph.style, before.style);
    assert.equal(glyph.y, before.y);
    if (glyph.unicode !== " ") assert.equal(glyph.advance, before.advance);
  }
  assert.ok(plain.glyphs.at(-4)!.advance < 7, "Arial Ta retains the real kerned advance");
  controller.abort(new Error("stop shaped justification"));
  assert.throws(() => paragraph.line(0, encode(text).length, Infinity, undefined, 8), error => error === controller.signal.reason);
});

it("retains the shaped paragraph bound and preserves an existing synchronous output on failure", () => {
  const text = "a\u0301a ".repeat(16385), previous = encode("previous PDF");
  assert.throws(() => docxBidiText(text, [{start: 0, length: text.length, autoKerning: true, bold: false, italic: false}], false, new AbortController().signal), /paragraph working limit/);
  const input = createStoredZipArchive({"word/document.xml": encode(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:pPr><w:jc w:val="both"/></w:pPr><w:r><w:rPr><w:rFonts w:ascii="Arial"/><w:sz w:val="24"/><w:kern w:val="2"/></w:rPr><w:t>${text}</w:t></w:r></w:p></w:body></w:document>`)});
  const original = input.slice(), files = new Map([["/input.docx", input], ["/input.pdf", previous]]);
  const result = runSofficeCliSync(["--headless", "--convert-to", "pdf", "/input.docx"], files);
  assert.equal(result.exitCode, 1);
  assert.match(result.stderr, /paragraph working limit/);
  assert.deepEqual(files, new Map([["/input.docx", original], ["/input.pdf", previous]]));
});

it("paints expanded highlights and rules while retaining real color boundaries", () => {
  const text = "Ta aa Tail", base = {bold: false, italic: false, size: 12, fontFamily: "Arial" as const, autoKerning: true, underline: 1, strike: true, highlight: true};
  const paragraph = docxBidiText(text, [
    {...base, start: 0, end: 6, length: 6, color: "FF0000"},
    {...base, start: 6, end: 10, length: 4, color: "0000FF"}
  ], false, new AbortController().signal)!;
  const displays = [false, true].map(justify => {
    const line = paragraph.line(0, text.length, Infinity, undefined, justify ? 8 : 0), pdf = PdfDocument.create(), page = pdf.addPage({width: 336, height: 792});
    drawDocxBidiLine(pdf, page, {...line, images: []}, 72, 700, 12, 0.1, true);
    return page.evaluateDisplayList();
  });
  const [plain, expanded] = displays;
  assert.deepEqual(expanded!.glyphs.map(g => [g.unicode, g.color, g.baselineY]), plain!.glyphs.map(g => [g.unicode, g.color, g.baselineY]));
  const rectangles = displays.map(display => display.paths.filter(path => path.fillColor).flatMap(path => path.segments.filter(segment => segment.kind === "rect")));
  assert.equal(rectangles[0]!.length, 2);
  assert.equal(rectangles[1]!.length, 2);
  assert.ok(rectangles[1]![0]!.width > rectangles[0]![0]!.width + 15);
  assert.ok(rectangles[1]![1]!.x > rectangles[0]![1]!.x + 15);
  assert.ok(Math.abs(rectangles[1]![1]!.width - rectangles[0]![1]!.width) < 1e-9);
  for (const display of displays) assert.ok(display.paths.some(path => path.strokeColor), "underline and strike remain painted");
});
