import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {it} from "node:test";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile, readFuseDirectory} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {PdfDocument} from "@poe-code/pdf-ast";
import {defaultSsconvertLimits} from "@poe-code/spreadsheet-engine";
import {readCfb} from "@poe-code/spreadsheet-format-xls/biff-binary";
import {writeCfb} from "@poe-code/spreadsheet-format-xls/biff-write-binary";
import {createSofficeCommand, readZipArchiveEntries, runSofficeCli, runSofficeFileCli} from "./index.js";

const plain = new Uint8Array(readFileSync(new URL("./fixtures/legacy-word/legacy-text.doc", import.meta.url)));
const context = {signal: new AbortController().signal, limits: defaultSsconvertLimits,
  environment: {env: {}, locale: "C", timezone: "UTC"}, own() {}};
// MS-DOC ChpxFkp: first paragraph bold/italic, 18pt red; second resets to 12pt.
function formatted(corrupt = false, change?: (word: Uint8Array, table: Uint8Array) => void) {
  const streams = new Map(readCfb(plain.slice(), context));
  const word = streams.get("WordDocument")!, fib = new DataView(word.buffer, word.byteOffset);
  const tableBytes = streams.get("1Table")!;
  const table = new DataView(tableBytes.buffer, tableBytes.byteOffset, tableBytes.byteLength);
  const start = table.getUint32(fib.getUint32(250, true) + 8, true) * 512;
  const page = word.subarray(start, start + 512), view = new DataView(page.buffer, page.byteOffset);
  page.fill(0); page[511] = 2;
  [2048, 2070, 2094].forEach((value, i) => view.setUint32(i * 4, value, true));
  page[12] = 200; page[13] = 220;
  const rich = [0x35, 8, 1, 0x36, 8, 1, 0x43, 0x4a, 36, 0, 0x42, 0x2a, 6];
  const reset = [0x35, 8, 0, 0x36, 8, 0, 0x43, 0x4a, 24, 0, 0x42, 0x2a, 0];
  page[400] = corrupt ? 255 : rich.length; page.set(rich, 401);
  page[440] = reset.length; page.set(reset, 441);
  change?.(word, tableBytes);
  return writeCfb(streams, context);
}
const input = formatted(), encoder = new TextEncoder(), decoder = new TextDecoder();
for (const format of ["pdf", "docx", "html", "rtf", "odt", "txt"]) it(`imports formatted Word97 body to ${format}`, async () => {
  const files = new Map([["/input.doc", input], [`/input.${format}`, encoder.encode("KEEP")]]);
  const result = await runSofficeCli(["--convert-to", format, "/input.doc"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stderr, "");
  assert.ok(result.stdout.includes(`convert /input.doc -> /input.${format}`));
  assert.deepEqual(files.get("/input.doc"), input);
  const output = files.get(`/input.${format}`)!;
  if (format === "pdf") {
    const page = PdfDocument.load(output).getPage(0), glyphs = page.evaluateDisplayList().glyphs;
    const first = glyphs.find(g => g.unicode === "F")!, second = glyphs.find(g => g.unicode === "S")!;
    assert.equal(first.fontSize, 18);
    assert.ok((first.fontName.includes("Bold") && (first.fontName.includes("Italic") || first.fontName.includes("Oblique"))), first.fontName);
    assert.equal(second.fontSize, 12);
    assert.ok(!second.fontName.includes("Bold") && !second.fontName.includes("Italic"), second.fontName);
  } else if (format === "txt") assert.equal(decoder.decode(output), "First line\nSecond line\n");
  else if (format === "docx") {
    const xml = decoder.decode(readZipArchiveEntries(output).get("word/document.xml"));
    assert.ok(xml.includes('<w:b w:val="1"/>'), xml);
    assert.ok(xml.includes('<w:sz w:val="36"/>'), xml);
    assert.ok(xml.includes('FF0000'), xml);
  } else if (format === "html") {
    const html = decoder.decode(output);
    assert.ok(html.includes("<b>"), html); assert.ok(html.includes("<i>"), html);
    assert.ok(html.includes("18pt"), html);
  } else {
    const args = ["--convert-to", "pdf", `/input.${format}`];
    assert.equal((await runSofficeCli(args, files)).exitCode, 0);
    const first = PdfDocument.load(files.get("/input.pdf")!).getPage(0).evaluateDisplayList().glyphs.find(g => g.unicode === "F")!;
    assert.equal(first.fontSize, 18);
    assert.ok((first.fontName.includes("Bold") && (first.fontName.includes("Italic") || first.fontName.includes("Oblique"))), first.fontName);
  }
});
it("rejects malformed character formatting without replacing output", async () => {
  const input = formatted(true), keep = encoder.encode("KEEP");
  const files = new Map([["/input.doc", input], ["/input.docx", keep]]);
  const result = await runSofficeCli(["--convert-to", "docx", "/input.doc"], files);
  assert.equal(result.exitCode, 1); assert.equal(result.stdout, "");
  assert.deepEqual(files, new Map([["/input.doc", input], ["/input.docx", keep]]));
});

it("retains paragraph alignment, indents and spacing independently of the following paragraph", async () => {
  const input = formatted(false, (word, table) => {
    const fib = new DataView(word.buffer, word.byteOffset), index = new DataView(table.buffer, table.byteOffset);
    const start = index.getUint32(fib.getUint32(258, true) + 8, true) * 512;
    const page = word.subarray(start, start + 512), view = new DataView(page.buffer, page.byteOffset);
    page.fill(0); page[511] = 2;
    [2048, 2070, 2094].forEach((value, i) => view.setUint32(i * 4, value, true));
    page[12] = 200; page[25] = 220;
    const properties = [0, 0, 3, 0x24, 1, 0x5e, 0x84, 0xd0, 2, 0x13, 0xa4, 0xf0, 0, 0x14, 0xa4, 0x78, 0];
    page[400] = (properties.length + 1) / 2; page.set(properties, 401);
    page[440] = 0; page[441] = 1; // Even-sized PAPX uses the extended length form.
  });
  const files = new Map([["/input.doc", input]]);
  const result = await runSofficeCli(["--convert-to", "docx", "/input.doc"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  const xml = decoder.decode(readZipArchiveEntries(files.get("/input.docx")!).get("word/document.xml"));
  const paragraphs = xml.split("<w:p>").slice(1);
  assert.ok(paragraphs[0]!.includes('<w:jc w:val="center"/>'), xml);
  assert.ok(paragraphs[0]!.includes('w:left="720"'), xml);
  assert.ok(paragraphs[0]!.includes('<w:spacing w:before="240" w:after="120"'), xml);
  assert.ok(!paragraphs[1]!.includes('w:val="center"'), xml);
});
for (const route of ["file", "command"] as const) it(`exposes formatted Word conversion through ${route}`, async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.doc", input);
    let stdout = "", stderr = "";
    const sinks = {stdout: {async write(bytes: Uint8Array) {stdout += decoder.decode(bytes);}}, stderr: {async write(bytes: Uint8Array) {stderr += decoder.decode(bytes);}}};
    const args = ["--convert-to", "docx", "/input.doc"];
    const result = route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...sinks})
      : await createSofficeCommand().execute({command: "soffice", fs, cwd: "/", env: {}, signal: new AbortController().signal,
        stdin: toByteSource(""), ...sinks, ...createCommandArguments(args)});
    assert.equal(result.exitCode, 0, stderr); assert.equal(stderr, ""); assert.ok(stdout.includes("input.docx"));
    const xml = decoder.decode(readZipArchiveEntries(await readFuseFile(fs, "/input.docx")).get("word/document.xml"));
    assert.ok(xml.includes('<w:sz w:val="36"/>'), xml);
    assert.deepEqual(await readFuseFile(fs, "/input.doc"), input);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => decoder.decode(entry.name)).sort(), ["input.doc", "input.docx"]);
  } finally {await fs.destroy();}
});
for (const mode of ["budget", "cancel"] as const) it(`preserves formatted input and destination on ${mode}`, async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), keep = encoder.encode("KEEP");
  try {
    await writeFuseFile(fs, "/input.doc", input); await writeFuseFile(fs, "/input.docx", keep);
    await assert.rejects(runSofficeFileCli(["--convert-to", "docx", "/input.doc"], {
      filesystem: mode === "cancel" ? {...fs, async publish(...args) {controller.abort(); return fs.publish!(...args);}} : fs,
      signal: controller.signal, limits: mode === "budget" ? {maxOutputBytes: 10} : {},
      stdout: {async write() {assert.fail("No success output");}}, stderr: {async write() {}}
    }));
    assert.deepEqual(await readFuseFile(fs, "/input.doc"), input);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), keep);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => decoder.decode(entry.name)).sort(), ["input.doc", "input.docx"]);
  } finally {await fs.destroy();}
});

for (const defect of ["style cycle", "formatting page outside document", "piece modifiers"] as const) it(`rejects ${defect} before publishing formatted output`, async () => {
  const input = formatted(false, (word, table) => {
    const fib = new DataView(word.buffer, word.byteOffset), index = new DataView(table.buffer, table.byteOffset);
    if (defect === "style cycle") {
      const start = fib.getUint32(162, true), header = index.getUint16(start, true);
      index.setUint16(start + header + 6, 1, true);
    } else if (defect === "formatting page outside document") index.setUint32(fib.getUint32(250, true) + 8, 0xfffffff, true);
    else index.setUint16(fib.getUint32(418, true) + 19, 1, true);
  });
  const keep = encoder.encode("KEEP"), files = new Map([["/input.doc", input], ["/input.pdf", keep]]);
  const result = await runSofficeCli(["--convert-to", "pdf", "/input.doc"], files);
  assert.equal(result.exitCode, 1); assert.equal(result.stdout, "");
  assert.deepEqual(files, new Map([["/input.doc", input], ["/input.pdf", keep]]));
});

it("matches recorded LibreOffice character styles and explicit resets from a real Word97 file", async () => {
  const input = new Uint8Array(readFileSync(new URL("./fixtures/legacy-word/formatted.doc", import.meta.url)));
  const files = new Map([["/input.doc", input]]);
  const result = await runSofficeCli(["--convert-to", "pdf", "/input.doc"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  const page = PdfDocument.load(files.get("/input.pdf")!).getPage(0), glyphs = page.evaluateDisplayList().glyphs;
  // Recorded LibreOffice 24.2.7.2 PDF properties; Times is the metric-compatible serif fallback.
  for (const [letter, size, boldItalic, color] of [
    ["I", 18, true, {r: 1, g: 0, b: 0}], ["R", 12, false, {r: 0, g: 0, b: 0}],
    ["P", 12, false, {r: 0, g: 0, b: 0}], ["D", 16, true, {r: 0, g: 0, b: 1}]
  ] as const) {
    const glyph = glyphs.find(glyph => glyph.unicode === letter)!;
    assert.equal(glyph.fontSize, size, letter);
    assert.equal(glyph.fontName.includes("BoldItalic"), boldItalic, letter);
    assert.deepEqual(glyph.color, color, letter);
  }
  assert.ok(glyphs[0]!.matrix[4] > 200, "The inherited paragraph remains centered");
  assert.equal((await runSofficeCli(["--convert-to", "docx", "/input.doc"], files)).exitCode, 0);
  const xml = decoder.decode(readZipArchiveEntries(files.get("/input.docx")!).get("word/document.xml"));
  assert.ok(xml.includes('w:ascii="Liberation Serif"'), xml);
  assert.ok(xml.includes('<w:spacing w:before="240" w:after="120"/>'), xml);
  assert.ok(xml.includes('<w:b w:val="0"/>'), xml);
  assert.deepEqual(files.get("/input.doc"), input);
});
