import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {readFile} from "node:fs/promises";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCliSync} from "./index.js";
import {RetainedOfficeBlocks} from "./retained-office-blocks.js";
import reference from "./fixtures/docx-table-uniform-underline.json" with {type: "json"};

const source = await readFile(new URL("./fixtures/docx-nbsp-tracking/table.docx", import.meta.url));
async function convert(family: string, kind: string, route: "command" | "sync", text = "xxxx") {
  const entries = readZipArchiveEntries(source);
  const xml = reference.xml.replace('w:ascii="Arial" w:hAnsi="Arial" w:eastAsia="Arial" w:cs="Arial"', `w:ascii="${family}" w:hAnsi="${family}" w:eastAsia="${family}" w:cs="${family}"`).replace('w:val="single"', `w:val="${kind}"`).replace("xxxx", text);
  entries.set("word/document.xml", new TextEncoder().encode(xml));
  const input = createStoredZipArchive(Object.fromEntries(entries)), original = input.slice();
  const fs = createMemoryFuseFileSystem(), files = new Map([["/input.docx", input]]);
  try {
    await writeFuseFile(fs, "/input.docx", input);
    const args = ["--headless", "--convert-to", "pdf", "--outdir", "/output", "/input.docx"];
    let stderr = "";
    const result = route === "sync" ? runSofficeCliSync(args, files) : await createSofficeCommand().execute({
      command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal,
      stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}
    });
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
    assert.deepEqual(files.get("/input.docx"), original);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
    const pdf = PdfDocument.load(route === "sync" ? files.get("/output/input.pdf")! : await readFuseFile(fs, "/output/input.pdf"));
    assert.equal(pdf.pageCount, 1);
    return pdf.getPage(0);
  } finally {await fs.destroy();}
}

// Actual converter 2.7.2 / LibreOfficeDev 24.8.8.0.0 Emscripten,
// wrapper b72a3d584bc28c5111afafcf25def7a24fb5fcb0. Recorded PDF glyphs,
// strokes and pixels, including six plain controls across both public APIs.
for (const route of ["command", "sync"] as const)
for (const record of reference.records)
it(`matches uniform table ${record.family} ${record.kind} underline origin (${route})`, async () => {
  const page = await convert(record.family, record.kind, route);
  assert.equal(page.width, 612); assert.equal(page.height, 792);
  const {glyphs, paths} = page.evaluateDisplayList();
  assert.deepEqual(glyphs.map(g => [g.unicode, +g.matrix[4].toFixed(3), +g.baselineY.toFixed(3), g.fontName.split("+").at(-1), g.fontSize]), record.glyphs);
  assert.equal(paths.length, record.lines.length);
  for (const [index, path] of paths.entries()) {
    const [start, end] = path.segments;
    assert.ok(start?.kind === "move" && end?.kind === "line");
    assert.deepEqual([start.x, end.x, start.y, path.strokeWidth!].map(v => +v.toFixed(3)), record.lines[index]);
    assert.equal(start.y, end.y);
    assert.deepEqual(path.strokeColor, {r: 0, g: 0, b: 0});
    assert.deepEqual(path.strokeMatrix, [1, 0, 0, 1, 90.1, glyphs[0]!.baselineY]);
  }
  for (const glyph of glyphs) assert.deepEqual(glyph.color, {r: 0, g: 0, b: 0});
  for (const [index, scale] of [2, 4, 8].entries())
    assert.equal(createHash("sha256").update(page.renderToBitmap({scale}).data).digest("hex"), record.pixels[index], `${scale * 72} DPI`);
});

// These controls record existing spans, including the separate ordinary-space
// width defect. They are intentionally not claims of reference width parity.
const controls = [
  {family: "Arial", glyphs: [90.1, 98.764, 107.45, 110.8, 119.464], spans: [[90, 107.328], [107.35, 110.686], [110.7, 128.028]], width: 37.992},
  {family: "Times New Roman", glyphs: [90.1, 98.764, 107.45, 110.45, 119.114], spans: [[90, 107.328], [107.35, 110.35], [110.35, 127.678]], width: 37.656},
  {family: "Courier New", glyphs: [90.1, 97.3, 104.5, 111.7, 118.9], spans: [[90, 104.4], [104.4, 111.6], [111.6, 126]], width: 36}
];
for (const route of ["command", "sync"] as const)
for (const kind of ["single", "double"])
for (const control of controls)
it(`preserves ${control.family} ${kind} table NBSP origins and ordinary-space widths (${route})`, async () => {
  const page = await convert(control.family, kind, route, "HH\u00a0HH");
  const {glyphs, paths} = page.evaluateDisplayList();
  assert.deepEqual(glyphs.slice(0, 5).map(g => +g.matrix[4].toFixed(3)), control.glyphs);
  assert.deepEqual(paths.map(path => {
    const [start, end] = path.segments;
    assert.ok(start?.kind === "move" && end?.kind === "line");
    return [start.x, end.x].map(v => +v.toFixed(3));
  }), (kind === "double" ? [0, 0, 1, 1, 2, 2] : [0, 1, 2]).map(index => control.spans[index]));
  const ordinary = (await convert(control.family, kind, route, "HH HH")).evaluateDisplayList();
  assert.equal(ordinary.paths.length, kind === "double" ? 2 : 1);
  for (const path of ordinary.paths) {
    const [start, end] = path.segments;
    assert.ok(start?.kind === "move" && end?.kind === "line");
    assert.equal(start.x, 90.1);
    assert.equal(+(end.x - start.x).toFixed(3), control.width);
  }
});

for (const kind of ["single", "double"])
it(`keeps table ${kind} NBSP origins across one-byte storage chunks`, async t => {
  const whole = await convert("Arial", kind, "command", "HH\u00a0HH");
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
  const split = await convert("Arial", kind, "command", "HH\u00a0HH");
  assert.ok(chunks >= 6);
  const {glyphs, paths} = split.evaluateDisplayList();
  const positions = (page: typeof whole) => page.evaluateDisplayList().glyphs.map(g => [g.unicode, +g.matrix[4].toFixed(6), +g.baselineY.toFixed(6)]);
  assert.deepEqual(positions(split), positions(whole));
  const starts = paths.map(path => {
    const start = path.segments[0];
    assert.ok(start?.kind === "move");
    return +start.x.toFixed(3);
  });
  // Storage chunks can split strokes; each hard-blank portion must still
  // begin on the logical grid, including text buffered before the NBSP.
  for (const start of [90, 107.35, 110.7]) assert.ok(starts.includes(start));
  assert.equal(starts[0], 90);
  assert.equal(glyphs[0]!.matrix[4], 90.1);
});
