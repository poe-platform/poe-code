import targets from "./fixtures/rtf-hyperlink-targets.json" with { type: "json" };
import advances from "./fixtures/rtf-hyperlink-advances.json" with { type: "json" };
import assert from "node:assert/strict";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { PDFDocument, PDFDict, PDFName, PDFString, PDFHexString } from "pdf-lib";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, runSofficeCli, runSofficeCliSync, runSofficeFileCli } from "./index.js";

const encode = (text: string) => new TextEncoder().encode(text);
const target = "https://example.test/report?id=7";
const reported = String.raw`{\rtf1\ansi\deff0{\fonttbl{\f0\fswiss Arial;}}\paperw12240\paperh15840\margl1440\margr1440\margt1440\margb1440\f0\fs24 \pard Before {\field{\*\fldinst HYPERLINK "https://example.test/report?id=7"}{\fldrslt link}} after\par}`;
type Route = "sync" | "async" | "file" | "command";
async function convert(source: string, route: Route) {
  const input = encode(source), original = input.slice();
  const args = ["--headless", "--convert-to", "pdf", "--outdir", "/output", "/input.rtf"];
  if (route === "sync" || route === "async") {
    const files = new Map([["/input.rtf", input]]);
    const result = await (route === "sync" ? runSofficeCliSync : runSofficeCli)(args, files);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(files.get("/input.rtf"), original);
    return files.get("/output/input.pdf")!;
  }
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/input.rtf", input);
  let diagnostic = "";
  const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) { diagnostic += new TextDecoder().decode(bytes); }}};
  const result = route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...io}) : await createSofficeCommand().execute({
    command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), ...io
  });
  assert.equal(result.exitCode, 0, diagnostic);
  assert.deepEqual(await readFuseFile(fs, "/input.rtf"), original);
  return readFuseFile(fs, "/output/input.pdf");
}

for (const route of ["sync", "async", "file", "command"] as const) it(`preserves the reported RTF hyperlink and plain control (${route})`, async t => {
  const fetch = t.mock.method(globalThis, "fetch", async () => { throw new Error("Must not fetch hyperlinks"); });
  const output = await convert(reported, route), pdf = PdfDocument.load(output), display = pdf.getPage(0).evaluateDisplayList();
  const control = PdfDocument.load(await convert(reported.replace(String.raw`{\field{\*\fldinst HYPERLINK "https://example.test/report?id=7"}{\fldrslt link}}`, "link"), route));
  assert.equal(display.glyphs.map(g => g.unicode).join(""), "Before link after");
  assert.deepEqual(display.annotations.map(a => a.uri), [target]);
  const plain = control.getPage(0).evaluateDisplayList();
  assert.deepEqual(pdf.getPage(0).getMediaBox(), control.getPage(0).getMediaBox());
  assert.deepEqual(pdf.getPage(0).getCropBox(), control.getPage(0).getCropBox());
  assert.equal(pdf.getPage(0).getRotation(), control.getPage(0).getRotation());
  assert.deepEqual(plain.annotations, []);
  assert.deepEqual(display.paths, plain.paths);
  assert.deepEqual(display.images, plain.images);
  // Recorded LibreOffice WASM 24.8.8: the plain PDF paints one portion at
  // 72.1pt; the linked PDF paints portions at 72.1, 110.8 and 128.8pt.
  // Arial 12 PDF advances are 38.652pt for "Before " and 18pt for "link".
  // Both writers must complete the layout portion, including its twip rounding.
  const metrics = (glyphs: typeof display.glyphs) => glyphs.map(g => [g.unicode, g.fontName, g.fontSize, g.color,
    g.matrix.slice(0, 4), g.baselineY, Number(g.advanceWidth.toFixed(6)),
    Number((g.bbox[2] - g.bbox[0]).toFixed(6)), Number((g.bbox[3] - g.bbox[1]).toFixed(6))]);
  assert.deepEqual(metrics(display.glyphs), metrics(plain.glyphs));
  for (const [index, glyph] of display.glyphs.entries()) {
    const boundaryAdvance = index >= 7 ? 0.048 : 0;
    assert.ok(Math.abs(glyph.matrix[4] - plain.glyphs[index]!.matrix[4] - boundaryAdvance) < 0.000001, `glyph ${index}: expected linked-minus-plain X ${boundaryAdvance}`);
    if (!glyph.unicode.trim()) continue;
    const [x1, y1, x2, y2] = glyph.bbox;
    const hits = display.annotations.filter(a => (x1 + x2) / 2 > a.rect[0] && (x1 + x2) / 2 < a.rect[2] && (y1 + y2) / 2 > a.rect[1] && (y1 + y2) / 2 < a.rect[3]);
    assert.deepEqual(hits.map(a => a.uri), index >= 7 && index < 11 ? [target] : [], glyph.unicode);
  }
  const independent = await PDFDocument.load(output);
  const annotation = independent.getPage(0).node.Annots()!.lookup(0, PDFDict);
  assert.equal(annotation.lookup(PDFName.of("Subtype"), PDFName).toString(), "/Link");
  const action = annotation.lookup(PDFName.of("A"), PDFDict);
  assert.equal(action.lookup(PDFName.of("S"), PDFName).toString(), "/URI");
  assert.equal(action.lookup(PDFName.of("URI"), PDFString, PDFHexString).decodeText(), target);
  assert.equal(fetch.mock.callCount(), 0);
});

// Recorded LibreOffice WASM 24.8.8 linked-minus-plain glyph origins, extracted
// from PDF text streams and widths rather than raster coordinates.
// LibreOffice d1c9e0e4: SwFntObj::GetTextSize completes each portion;
// PDFWriterImpl::drawHorizontalGlyphs truncates signed per-glyph TJ adjustments.
for (const sample of advances) for (const route of ["sync", "file"] as const)
it(`preserves hyperlink portion advances for ${sample.family} ${sample.size}pt (${route})`, async () => {
  const source = reported.replace("Arial", sample.family).replace(String.raw`\fs24`, `\\fs${sample.size * 2}`);
  const plain = source.replace(String.raw`{\field{\*\fldinst HYPERLINK "https://example.test/report?id=7"}{\fldrslt link}}`, "link");
  const linkedDisplay = PdfDocument.load(await convert(source, route)).getPage(0).evaluateDisplayList();
  const plainDisplay = PdfDocument.load(await convert(plain, route)).getPage(0).evaluateDisplayList();
  assert.deepEqual(linkedDisplay.annotations.map(a => a.uri), [target]);
  assert.deepEqual(plainDisplay.annotations, []);
  const linkedGlyphs = linkedDisplay.glyphs, plainGlyphs = plainDisplay.glyphs;
  assert.equal(linkedGlyphs.map(g => g.unicode).join(""), "Before link after");
  assert.equal(plainGlyphs.map(g => g.unicode).join(""), "Before link after");
  assert.deepEqual(linkedGlyphs.map(g => g.unicode), [..."Before link after"]);
  assert.deepEqual(plainGlyphs.map(g => g.unicode), sample.family === "Calibri" ? [..."Before link a", "ft", "e", "r"] : [..."Before link after"]);
  const identities = (glyphs: typeof linkedGlyphs) => glyphs.map(g => [g.unicode, g.charCode, g.fontName, g.fontSize, g.baselineY]);
  assert.deepEqual(identities(linkedGlyphs.slice(0, sample.family === "Calibri" ? 13 : undefined)),
    identities(plainGlyphs.slice(0, sample.family === "Calibri" ? 13 : undefined)));
  // Calibri's plain continuation now admits its recorded ft ligature. The
  // linked path retains its clusters; compare the unchanged prefix here.
  linkedGlyphs.slice(0, sample.family === "Calibri" ? 13 : undefined).forEach((glyph, index) => {
    const delta = glyph.matrix[4] - plainGlyphs[index]!.matrix[4];
    assert.ok(Math.abs(delta - sample.deltas[index]!) < 0.000001, `glyph ${index}: ${delta} vs ${sample.deltas[index]}`);
  });
});

for (const route of ["sync", "file"] as const) it(`decodes field quotes, backslashes and RTF escapes with scoped labels (${route})`, async () => {
  const source = String.raw`{\rtf1 Before {\field{\*\fldinst HYPERLINK "https://example.test/a\\"b\\\\c/\'e9/\u937?/\{x\}?q=&amp;"}{\fldrslt li{\b nk}}}{\field{\*\fldinst HYPERLINK https://example.test/second}{\fldrslt next}} after {\field{\*\fldinst DATE}{\fldrslt today}} {\field{\*\fldinst HYPERLINK ""}{\fldrslt empty}}}`;
  const display = PdfDocument.load(await convert(source, route)).getPage(0).evaluateDisplayList();
  assert.equal(display.glyphs.map(g => g.unicode).join(""), "Before linknext after today empty");
  assert.deepEqual(display.annotations.map(a => a.uri), ['https://example.test/a%5C%22b%5C%5Cc/%C3%A9/%CE%A9/%7Bx%7D?q=&amp;', "https://example.test/second"]);
});

it("retains a long RTF URI across input and storage pages", async () => {
  const uri = "https://example.test/" + "path".repeat(2200);
  const source = String.raw`{\rtf1{\field{\*\fldinst HYPERLINK "${uri}"}{\fldrslt link}}}`;
  const display = PdfDocument.load(await convert(source, "file")).getPage(0).evaluateDisplayList();
  assert.deepEqual(display.annotations.map(a => a.uri), [uri]);
});

for (const mode of ["cancel", "output-limit"] as const) it(`keeps RTF source and existing output on ${mode}`, async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error("cancel RTF link conversion");
  const source = encode(reported), previous = encode("previous output");
  await writeFuseFile(fs, "/input.rtf", source);
  await writeFuseFile(fs, "/input.pdf", previous);
  const operation = runSofficeFileCli(["--convert-to", "pdf", "/input.rtf"], {
    filesystem: fs, signal: controller.signal, limits: mode === "output-limit" ? {maxOutputBytes: 100} : {},
    inputBudget: {check() { if (mode === "cancel") setTimeout(() => controller.abort(failure), 0); }},
    stdout: {async write() {}}, stderr: {async write() {}}
  });
  await assert.rejects(operation, error => mode === "cancel" ? error === failure : error instanceof RangeError);
  assert.deepEqual(await readFuseFile(fs, "/input.rtf"), source);
  assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
});

it("keeps field URI ownership separate across wrapped labels and input files", async () => {
  const fs = createMemoryFuseFileSystem(), wrapped = "wrapped ".repeat(24) + "label";
  const sources = [
    String.raw`{\rtf1 Before {\field{\*\fldinst HYPERLINK "${target}"}{\fldrslt ${wrapped}}} after}`,
    String.raw`{\rtf1{\field{\*\fldinst HYPERLINK "https://example.test/second"}{\fldrslt second}} after}`,
    String.raw`{\rtf1 Ordinary {\field{\*\fldinst HYPERLINK "unterminated}{\fldrslt text}}}`
  ];
  for (const [index, source] of sources.entries()) await writeFuseFile(fs, `/input${index}.rtf`, encode(source));
  const result = await runSofficeFileCli(["--convert-to", "pdf", ...sources.map((_, index) => `/input${index}.rtf`)], {
    filesystem: fs, stdout: {async write() {}}, stderr: {async write() {}}
  });
  assert.equal(result.exitCode, 0);
  for (const [index, source] of sources.entries()) {
    assert.deepEqual(await readFuseFile(fs, `/input${index}.rtf`), encode(source));
    const display = PdfDocument.load(await readFuseFile(fs, `/input${index}.pdf`)).getPage(0).evaluateDisplayList();
    if (index === 0) {
      assert.ok(new Set(display.annotations.map(a => a.rect[1])).size > 1);
      assert.ok(display.annotations.every(a => a.uri === target));
    } else assert.deepEqual(display.annotations.map(a => a.uri), index === 1 ? ["https://example.test/second"] : []);
    for (const glyph of display.glyphs.slice(-5)) {
      if (!glyph.unicode.trim()) continue;
      const [x1, y1, x2, y2] = glyph.bbox;
      assert.ok(!display.annotations.some(a => (x1 + x2) / 2 > a.rect[0] && (x1 + x2) / 2 < a.rect[2] && (y1 + y2) / 2 > a.rect[1] && (y1 + y2) / 2 < a.rect[3]));
    }
  }
});

// Recorded LibreOffice WASM 24.8.8 results; no reference runtime is needed.
for (const fixture of targets) it(`matches WASM hyperlink destination: ${fixture.name}`, async () => {
  const display = PdfDocument.load(await convert(fixture.source, "command")).getPage(0).evaluateDisplayList();
  assert.equal(display.glyphs.map(g => g.unicode).join(""), "Before link after");
  assert.deepEqual(display.annotations.map(a => a.uri), fixture.uris);
});
