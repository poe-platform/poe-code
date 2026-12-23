import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, runSofficeCli, runSofficeCliSync, runSofficeFileCli} from "./index.js";
import reference from "./fixtures/docx-note-kerning-paint/reference.json" with {type: "json"};
import {docxBidiText} from "./docx-bidi.js";
import {drawDocxBidiLine} from "./docx-bidi-pdf.js";
import type {DocBlock} from "./html.js";

async function convert(input: Uint8Array, route: "command" | "sync" | "async" | "file") {
  const original = input.slice(), files = new Map([["/input.docx", input]]), fs = createMemoryFuseFileSystem();
  const args = ["--headless", "--convert-to", "pdf", "/input.docx"];
  let stderr = "";
  const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {stderr += new TextDecoder().decode(bytes);}}};
  try {
    await writeFuseFile(fs, "/input.docx", input);
    const result = route === "sync" ? runSofficeCliSync(args, files) : route === "async" ? await runSofficeCli(args, files)
      : route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...io})
      : await createSofficeCommand().execute({fs, cwd: "/", signal: new AbortController().signal, command: "soffice", env: {}, ...createCommandArguments(args), stdin: toByteSource(""), ...io});
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
    assert.deepEqual(files.get("/input.docx"), original);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(),
      route === "sync" || route === "async" ? ["input.docx"] : ["input.docx", "input.pdf"]);
    return PdfDocument.load(route === "sync" || route === "async" ? files.get("/input.pdf")! : await readFuseFile(fs, "/input.pdf"));
  } finally {await fs.destroy();}
}

// Recorded @matbee/libreoffice-converter 2.7.2 WASM, wrapper
// b72a3d584bc28c5111afafcf25def7a24fb5fcb0. Original DOCX bytes are retained.
// Relative X isolates internal paint advances from generated-label placement.
// Each painter runs the matrix once; file/async exercise their shared retained path.
for (const route of ["command", "sync", "file", "async"] as const)
for (const sample of reference.filter(sample => route === "command" || route === "sync"
  || sample.name.startsWith("note-kern-paint-footnote-empty-styles") && sample.text === "AVATARToWA"))
it(`quantizes note kerning ${sample.name} (${route})`, async () => {
  const input = new Uint8Array(await readFile(new URL(`./fixtures/docx-note-kerning-paint/${sample.name}.docx`, import.meta.url)));
  const pdf = await convert(input, route);
  assert.equal(pdf.pageCount, 1);
  const glyphs = pdf.getPage(0).evaluateDisplayList().glyphs;
  assert.equal(glyphs.map(glyph => glyph.unicode).join(""), `Body11${sample.text}`);
  const note = glyphs.slice(6), first = note[0]!;
  for (const [index, glyph] of note.entries()) {
    assert.equal(glyph.fontName.replaceAll("-", ""), sample.font.replaceAll("-", ""));
    assert.equal(glyph.fontSize, sample.size);
    assert.equal(glyph.baselineY, first.baselineY);
    assert.deepEqual([glyph.color.r, glyph.color.g, glyph.color.b].map(value => Math.round(value * 255)),
      [sample.color >>> 16, sample.color >>> 8 & 255, sample.color & 255]);
    const x = glyph.matrix[4] - first.matrix[4];
    assert.ok(Math.abs(x - sample.x[index]!) < 0.0001, `glyph ${index}: relative X ${x}, expected ${sample.x[index]}`);
  }
});

type Style = NonNullable<DocBlock["styles"]>[number] & {length: number};
const text = "AVATARToWA", signal = new AbortController().signal;
const style: Style = {start: 0, end: text.length, length: text.length, bold: false, italic: false, fontFamily: "Arial", size: 11, autoKerning: true};

for (const properties of [{}, {color: "FF0000"}, {bold: true}, {size: 12.5}, {fontFamily: "Courier" as const},
  {underline: 1, strike: true, highlight: "FFFF00"}] satisfies Partial<Style>[])
it(`preserves note layout, formatting boundaries and equivalent splits: ${JSON.stringify(properties)}`, () => {
  const styles = [{...style, length: 5}, {...style, ...properties, start: 5, length: 5}];
  const shape = (runs: Style[], note: boolean) => docxBidiText<Style>(text, runs, false, signal, "ltr", undefined, true, note)!;
  const paragraph = shape(styles, true), raw = shape(styles, false);
  const line = paragraph.line(0, text.length), original = raw.line(0, text.length);
  assert.deepEqual(line.glyphs.map(glyph => {const copy = {...glyph}; delete copy.kerningPaintOffset; return copy;}), original.glyphs);
  assert.equal(line.width, original.width);
  for (let index = 0; index <= text.length; index++) {
    assert.equal(paragraph.widthAt(index), raw.widthAt(index));
    assert.deepEqual(line.anchor(index), original.anchor(index));
  }
  const split = shape(styles.flatMap(run => Array.from({length: run.length}, (_, index) => ({...run, start: run.start + index, length: 1}))), true).line(0, text.length);
  const positions = (value: typeof line) => value.glyphs.map(glyph => +(glyph.x + (glyph.kerningPaintOffset ?? 0)).toFixed(7));
  assert.deepEqual(positions(split), positions(line), "equivalent source splits keep cumulative rounding");
  const sample = reference.find(sample => sample.name === "note-kern-fonts-footnote-Arial-11-kern1-AVATARToWA")!;
  if (!Object.keys(properties).length) for (const [index, x] of positions(line).entries()) assert.ok(Math.abs(x - sample.x[index]!) < 0.0001);
  else {
    assert.equal(line.glyphs[5]!.kerningPaintOffset, 0, "a real formatting boundary keeps its original origin");
    const tail = docxBidiText<Style>(text.slice(5), [{...styles[1]!, start: 0}], false, signal, "ltr", undefined, true, true)!.line(0, 5);
    for (const [index, x] of positions(tail).entries()) assert.ok(Math.abs(positions(line)[index + 5]! - line.glyphs[5]!.x - x) < 0.000001);
  }
  const doc = PdfDocument.create(), before = doc.addPage(), after = doc.addPage();
  drawDocxBidiLine(doc, before, original, 72, 700, 11);
  drawDocxBidiLine(doc, after, line, 72, 700, 11);
  const old = before.evaluateDisplayList(), current = after.evaluateDisplayList();
  assert.deepEqual(current.paths, old.paths, "decoration geometry is unchanged");
  assert.equal(current.glyphs[0]!.matrix[4], old.glyphs[0]!.matrix[4]);
  assert.deepEqual(current.glyphs.map(glyph => [glyph.unicode, glyph.baselineY, glyph.fontName, glyph.fontSize, glyph.color]),
    old.glyphs.map(glyph => [glyph.unicode, glyph.baselineY, glyph.fontName, glyph.fontSize, glyph.color]));
  for (const [index, glyph] of current.glyphs.entries()) assert.ok(Math.abs(glyph.advanceWidth - old.glyphs[index]!.advanceWidth) < 1e-10);
});
