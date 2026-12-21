import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCliSync} from "./index.js";
import {RetainedOfficeBlocks} from "./retained-office-blocks.js";
import reference from "./fixtures/docx-nbsp-tracking/table-underlined-negative.json" with {type: "json"};

// Recorded converter 2.7.2 / LibreOfficeDev 24.8.8 WASM, wrapper b72a3d584bc28c5111afafcf25def7a24fb5fcb0.
// Cell x positions include the authored NBSP but exclude synthetic ASCII spaces:
// SwKernPortion paints those under CLIP, so raw path lengths are not visible widths.
// Decorations below record our unchanged geometry, NOT a claim of WASM parity.
// Zero tracking retains completed common NBSP spans; negative tracking retains
// the earlier raw spans. Color-only body paint must not alter either path.
const source = await readFile(new URL("./fixtures/docx-nbsp-tracking/table.docx", import.meta.url));
async function convert(xml: string, route: "command" | "sync") {
  const entries = readZipArchiveEntries(source);
  entries.set("word/document.xml", new TextEncoder().encode(xml));
  const input = createStoredZipArchive(Object.fromEntries(entries)), original = input.slice();
  const files = new Map([["/input.docx", input]]), fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.docx", input);
    const args = ["--headless", "--convert-to", "pdf", "--outdir", "/output", "/input.docx"];
    let stderr = "";
    const result = route === "sync" ? runSofficeCliSync(args, files)
      : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal,
        stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}});
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
    assert.deepEqual(files.get("/input.docx"), original);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
    const pdf = PdfDocument.load(route === "sync" ? files.get("/output/input.pdf")! : await readFuseFile(fs, "/output/input.pdf"));
    assert.equal(pdf.pageCount, 1);
    return pdf.getPage(0).evaluateDisplayList();
  } finally {await fs.destroy();}
}

for (const route of ["command", "sync"] as const)
for (const sample of reference.cases)
it(`completes authored cell glyph portions without changing ${sample.underline} decoration at ${sample.tracking} (${route})`, async () => {
  const xml = reference.xml.replace('w:val="-40"', `w:val="${sample.tracking}"`).replace('w:val="none"', `w:val="${sample.underline}"`);
  const display = await convert(xml, route);
  // Preserve every existing segment, endpoint, thickness and color. Baseline
  // underline geometry has independent defects even at zero tracking.
  assert.deepEqual(display.paths.map(path => {
    assert.deepEqual(path.strokeColor, {r: 0, g: 0, b: 0});
    assert.equal(path.strokeAlpha, 1);
    assert.equal(path.segments.length, 2);
    const [start, end] = path.segments;
    assert.equal(start!.kind, "move"); assert.equal(end!.kind, "line");
    if (start!.kind !== "move" || end!.kind !== "line") throw new Error("Expected underline line");
    assert.equal(start!.y, end!.y);
    return [start!.x, end!.x, start!.y, path.strokeWidth].map(value => Math.round(value * 1e6) / 1e6);
  }), sample.decorations);
  assert.equal(display.glyphs.map(glyph => glyph.unicode).join(""), "HH\u00a0HH" + reference.body.text);
  for (const [index, glyph] of display.glyphs.entries()) {
    const cell = index < 5, x = cell ? sample.x[index]! : reference.body.x[index - 5]!;
    assert.ok(Math.abs(glyph.matrix[4] - x) < 0.002, `glyph ${index} x=${glyph.matrix[4]}, expected ${x}`);
    assert.ok(Math.abs(glyph.baselineY - (cell ? 708.75 : 682.9)) < 0.002);
    assert.equal(glyph.fontSize, 12);
    assert.equal(glyph.fontName.split("+").at(-1), "LiberationSans");
    assert.deepEqual(glyph.color, {r: 0, g: 0, b: 0});
  }
});

for (const route of ["command", "sync"] as const)
for (const underline of ["single", "double"])
it(`keeps ${underline} glyph portions across equivalent runs and UTF-8 chunks (${route})`, async t => {
  const xml = reference.xml.replace('w:val="none"', `w:val="${underline}"`);
  const whole = await convert(xml, route);
  const table = RetainedOfficeBlocks.prototype.table;
  let chunks = 0;
  t.mock.method(RetainedOfficeBlocks.prototype, "table", async function(this: RetainedOfficeBlocks, ...args: Parameters<typeof table>) {
    const retained = await table.call(this, ...args);
    if (!retained?.paragraphs) return retained;
    const paragraphs = retained.paragraphs.bind(retained);
    return {...retained, async *paragraphs(...args: Parameters<typeof paragraphs>) {
      for await (const paragraph of paragraphs(...args)) yield {...paragraph, text: (async function*() {
        for await (const bytes of paragraph.text) for (const byte of bytes) {chunks++; yield Uint8Array.of(byte);}
      })()};
    }};
  });
  const properties = xml.slice(xml.indexOf("<w:rPr>"), xml.indexOf("</w:rPr>") + "</w:rPr>".length);
  const boundary = `</w:t></w:r><w:r>${properties}<w:t xml:space="preserve">`;
  const split = await convert(xml.replace("HH\u00a0HH", `H${boundary}H${boundary}\u00a0${boundary}H${boundary}H`), route);
  if (route === "command") assert.ok(chunks > 5);
  assert.equal(split.glyphs.length, whole.glyphs.length);
  for (const [index, glyph] of split.glyphs.entries()) {
    const expected = whole.glyphs[index]!;
    assert.equal(glyph.unicode, expected.unicode);
    assert.equal(glyph.fontName, expected.fontName);
    assert.equal(glyph.fontSize, expected.fontSize);
    assert.equal(glyph.baselineY, expected.baselineY);
    assert.ok(Math.abs(glyph.matrix[4] - expected.matrix[4]) < 0.000001);
  }
});
