import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {readFile} from "node:fs/promises";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCliSync} from "./index.js";
import {RetainedOfficeBlocks} from "./retained-office-blocks.js";
import nbsp from "./fixtures/docx-table-nbsp-underline.json" with {type: "json"};
import widths from "./fixtures/docx-table-underline-width.json" with {type: "json"};
import reference from "./fixtures/docx-table-uniform-underline.json" with {type: "json"};

const source = await readFile(new URL("./fixtures/docx-nbsp-tracking/table.docx", import.meta.url));
async function convert(family: string, kind: string, route: "command" | "sync", text = "xxxx", kerning: "on" | "off" | "absent" | "no-docdefaults" = "absent") {
  const entries = readZipArchiveEntries(source);
  let xml = reference.xml.replace('w:ascii="Arial" w:hAnsi="Arial" w:eastAsia="Arial" w:cs="Arial"', `w:ascii="${family}" w:hAnsi="${family}" w:eastAsia="${family}" w:cs="${family}"`).replace('w:val="single"', `w:val="${kind}"`).replace("xxxx", text);
  if (kerning === "on" || kerning === "off") xml = xml.replace("</w:rPr>", `<w:kern w:val="${kerning === "on" ? 2 : 0}"/></w:rPr>`);
  if (kerning === "no-docdefaults") {
    const styles = new TextDecoder().decode(entries.get("word/styles.xml"));
    const start = styles.indexOf("<w:docDefaults>"), end = styles.indexOf("</w:docDefaults>") + "</w:docDefaults>".length;
    assert.ok(start >= 0 && end > start);
    entries.set("word/styles.xml", new TextEncoder().encode(styles.slice(0, start) + styles.slice(end)));
  }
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
// strokes and pixels, including plain controls across both public APIs.
// NBSP references omit DrawStretchText ASCII blanks used only to paint the
// underline; every source glyph, including NBSP and body spaces, is retained.
for (const route of ["command", "sync"] as const)
for (const record of [...reference.records.map(record => ({...record, text: "xxxx"})), ...widths, ...nbsp])
it(`matches uniform table ${record.family} ${record.kind} underline ${record.text} (${route})`, async () => {
  const page = await convert(record.family, record.kind, route, record.text);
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
    assert.deepEqual(path.strokeMatrix, [1, 0, 0, 1, record.text.includes("\u00a0") ? start.x : 90.1, glyphs[0]!.baselineY]);
  }
  for (const glyph of glyphs) assert.deepEqual(glyph.color, {r: 0, g: 0, b: 0});
  for (const [index, scale] of [2, 4, 8].entries())
    assert.equal(createHash("sha256").update(page.renderToBitmap({scale}).data).digest("hex"), record.pixels[index], `${scale * 72} DPI`);
});

// Fresh recorded WASM controls keep the same cell glyphs and strokes with
// explicit w:kern=0/2 or absent w:kern, including missing docDefaults in Arial.
// Compare every foreground glyph to the matching plain conversion as well.
for (const route of ["command", "sync"] as const)
for (const family of ["Arial", "Times New Roman", "Courier New"])
for (const kerning of ["on", "off", "absent", ...(family === "Arial" ? ["no-docdefaults" as const] : [])] as const)
it(`keeps uniform table ${family} underline origins with ${kerning} kerning (${route})`, async () => {
  const plain = (await convert(family, "none", route, "xxxx", kerning)).evaluateDisplayList();
  assert.equal(plain.paths.length, 0);
  const foreground = (glyphs: typeof plain.glyphs) => glyphs.map(g => [g.unicode, g.matrix, g.fontName, g.fontSize, g.color]);
  for (const kind of ["single", "double"]) {
    const expected = reference.records.find(record => record.family === family && record.kind === kind)!;
    const {glyphs, paths} = (await convert(family, kind, route, "xxxx", kerning)).evaluateDisplayList();
    assert.deepEqual(foreground(glyphs), foreground(plain.glyphs));
    assert.deepEqual(glyphs.slice(0, 4).map(g => [g.unicode, +g.matrix[4].toFixed(3), +g.baselineY.toFixed(3), g.fontName.split("+").at(-1), g.fontSize]), expected.glyphs.slice(0, 4));
    assert.equal(paths.length, expected.lines.length);
    for (const [index, path] of paths.entries()) {
      const [start, end] = path.segments;
      assert.ok(start?.kind === "move" && end?.kind === "line");
      assert.equal(start.x, glyphs[0]!.matrix[4]);
      assert.deepEqual([start.x, end.x, start.y, path.strokeWidth!].map(v => +v.toFixed(3)), expected.lines[index]);
      assert.equal(start.y, end.y);
      assert.deepEqual(path.strokeColor, {r: 0, g: 0, b: 0});
      assert.deepEqual(path.strokeMatrix, [1, 0, 0, 1, 90.1, glyphs[0]!.baselineY]);
    }
  }
});

// NBSP controls retain their existing logical origins and separate portion widths.
// Ordinary-space spans use the recorded physical device widths.
const controls = [
  {family: "Arial", glyphs: [90.1, 98.764, 107.45, 110.8, 119.464], spans: [[90, 107.3], [107.35, 110.65], [110.7, 128]], width: 38},
  {family: "Times New Roman", glyphs: [90.1, 98.764, 107.45, 110.45, 119.114], spans: [[90, 107.3], [107.35, 110.35], [110.35, 127.65]], width: 37.6},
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
for (const kerning of ["absent", "on"] as const)
for (const text of ["HH\u00a0HH", "mm mm", ...(kerning === "absent" ? ["mm\u00a0mm", "nnnn\u00a0nnnn"] : [])])
it(`keeps table ${kind} ${text} spans across one-byte storage chunks (${kerning})`, async t => {
  const whole = await convert("Arial", kind, "command", text, kerning);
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
  const split = await convert("Arial", kind, "command", text, kerning);
  assert.equal(chunks, new TextEncoder().encode(text).length);
  const {glyphs, paths} = split.evaluateDisplayList();
  const positions = (page: typeof whole) => page.evaluateDisplayList().glyphs.map(g => [g.unicode, +g.matrix[4].toFixed(6), +g.baselineY.toFixed(6)]);
  assert.deepEqual(positions(split), positions(whole));
  if (text === "mm mm" || kerning === "absent") {
    assert.deepEqual(paths, whole.evaluateDisplayList().paths);
    return;
  }
  const starts = paths.map(path => {
    const start = path.segments[0];
    assert.ok(start?.kind === "move");
    return +start.x.toFixed(3);
  });
  // Storage chunks can split strokes; each hard-blank portion must still
  // begin on the logical grid, including text buffered before the NBSP.
  for (const start of kerning === "on" ? [90, 107.328, 110.664] : [90, 107.35, 110.7]) assert.ok(starts.includes(start), String(start));
  assert.equal(starts[0], 90);
  assert.equal(glyphs[0]!.matrix[4], 90.1);
});

for (const route of ["command", "sync"] as const)
it(`preserves kerned NBSP logical origins (${route})`, async () => {
  const {glyphs, paths} = (await convert("Arial", "double", route, "HH\u00a0HH", "on")).evaluateDisplayList();
  assert.deepEqual(glyphs.slice(0, 5).map(g => +g.matrix[4].toFixed(3)), [90.1, 98.764, 107.428, 110.752, 119.416]);
  assert.deepEqual(paths.map(path => {
    const [start, end] = path.segments;
    assert.ok(start?.kind === "move" && end?.kind === "line");
    return [start.x, end.x, start.y, path.strokeWidth!].map(value => +value.toFixed(3));
  }), [[90, 127.992, 707.85, 0.4], [90, 127.992, 706.55, 0.4]]);
});

for (const route of ["command", "sync"] as const)
for (const kind of ["single", "double"])
it(`keeps ordinary ${kind} widths with disabled kerning and missing defaults (${route})`, async () => {
  for (const kerning of ["off", "no-docdefaults"] as const) {
    // Removing docDefaults restores enabled kerning; explicit zero disables it.
    const expected = (await convert("Arial", kind, route, "AV To", kerning === "off" ? "absent" : "on")).evaluateDisplayList();
    const actual = (await convert("Arial", kind, route, "AV To", kerning)).evaluateDisplayList();
    assert.deepEqual(actual.paths, expected.paths);
    assert.deepEqual(actual.glyphs.slice(0, 5).map(g => [g.unicode, g.matrix, g.color]), expected.glyphs.slice(0, 5).map(g => [g.unicode, g.matrix, g.color]));
  }
});

for (const failure of ["output limit", "cancel publication"] as const)
it(`keeps table NBSP source and existing PDF atomic on ${failure}`, async () => {
  const entries = readZipArchiveEntries(source);
  entries.set("word/document.xml", new TextEncoder().encode(reference.xml.replace("xxxx", "mm\u00a0mm")));
  const input = createStoredZipArchive(Object.fromEntries(entries)), original = input.slice();
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), previous = new TextEncoder().encode("existing PDF");
  try {
    await writeFuseFile(fs, "/input.docx", input);
    await writeFuseFile(fs, "/input.pdf", previous);
    const publish = fs.publish!.bind(fs);
    if (failure === "cancel publication") fs.publish = async (...args) => {controller.abort(); return publish(...args);};
    await assert.rejects(async () => createSofficeCommand({limits: failure === "output limit" ? {maxOutputBytes: 10} : {}}).execute({
      command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(["--convert-to", "pdf", "/input.docx"]),
      signal: controller.signal, stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write() {}}
    }), failure === "output limit" ? {message: "Output byte limit exceeded"} : {name: "AbortError"});
    assert.deepEqual(input, original);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
    assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.docx", "input.pdf"]);
  } finally {await fs.destroy();}
});
