import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { PagedStorage } from "@poe-code/safe-fs/storage";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeCliSync, runSofficeFileCli } from "./index.js";
import measurements from "./fixtures/docx-table-smallcaps/metrics.json" with {type: "json"};

import localeMeasurements from "./fixtures/docx-table-turkish/metrics.json" with {type: "json"};

type Route = "command" | "file" | "async" | "sync";
async function convert(input: Uint8Array, route: Route) {
  const original = input.slice(), files = new Map([["/input.docx", input]]), fs = createMemoryFuseFileSystem();
  let largestRead = 0;
  const filesystem = {...fs, async read(...args: Parameters<typeof fs.read>) {
    largestRead = Math.max(largestRead, args[3]); return fs.read(...args);
  }};
  const args = ["--headless", "--convert-to", "pdf", "/input.docx"];
  try {
    await writeFuseFile(fs, "/input.docx", input);
    let stderr = "";
    const context = {fs: filesystem, cwd: "/", signal: new AbortController().signal};
    const streams = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {stderr += new TextDecoder().decode(bytes);}}};
    const result = route === "sync" ? runSofficeCliSync(args, files) : route === "async" ? await runSofficeCli(args, files)
      : route === "file" ? await runSofficeFileCli(args, {...context, filesystem, ...streams})
      : await createSofficeCommand().execute({...context, command: "soffice", env: {}, ...createCommandArguments(args), stdin: toByteSource(""), ...streams});
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
    assert.deepEqual(files.get("/input.docx"), original);
    if (route === "command" || route === "file") assert.ok(largestRead > 0 && largestRead <= 16384, `bounded reads: ${largestRead}`);
    const pdf = PdfDocument.load(route === "sync" || route === "async" ? files.get("/input.pdf")! : await readFuseFile(fs, "/input.pdf"));
    assert.equal(pdf.pageCount, 1);
    return pdf.getPage(0).evaluateDisplayList();
  } finally { await fs.destroy(); }
}

// Recorded LibreOffice WASM 24.8.8.0, converter 2.7.2,
// core d1c9e0e4e1ddeb24fe8f93e56860b3765043f8b1. No oracle runs in tests.
for (const route of ["command", "file", "async", "sync"] as const)
for (const sample of measurements.filter(sample => route === "command" || route === "sync" || sample.name === "table-direct"))
it(`preserves DOCX small caps ${sample.name} (${route})`, async () => {
  const input = new Uint8Array(await readFile(new URL(`./fixtures/docx-table-smallcaps/${sample.name}.docx`, import.meta.url)));
  const {glyphs} = await convert(input, route);
  const row = glyphs.slice(0, 20);
  assert.equal(row.map(g => g.unicode).join(""), sample.text);
  for (const [index, glyph] of row.entries()) {
    assert.ok(Math.abs(glyph.fontSize - sample.sizes[index]!) < 0.001, `font size of glyph ${index}`);
    assert.ok(Math.abs(glyph.matrix[4] - row[0]!.matrix[4] - (sample.x[index]! - sample.x[0]!)) < 0.15, `advance of glyph ${index}`);
    assert.equal(glyph.baselineY, row[0]!.baselineY, "shared baseline");
    if (route !== "sync" || sample.name === "body-direct") assert.ok(Math.abs(792 - glyph.baselineY - sample.baseline) < 0.051, `baseline of glyph ${index}: ${glyph.baselineY}`);
  }
  assert.equal(glyphs.slice(20).map(g => g.unicode).join(""), "Second body paragraph.");
});

for (const route of ["command", "async", "sync"] as const)
for (const sample of localeMeasurements.filter(sample => route === "command" || route === "sync" || sample.name === "direct"))
it(`honors Turkish table small caps ${sample.name} (${route})`, async () => {
  const input = new Uint8Array(await readFile(new URL(`./fixtures/docx-table-turkish/${sample.name}.docx`, import.meta.url)));
  const {glyphs} = await convert(input, route);
  assert.equal(glyphs.slice(0, 20).map(g => g.unicode).join(""), sample.text);
  for (const [index, glyph] of glyphs.slice(0, 20).entries()) {
    assert.ok(Math.abs(glyph.fontSize - sample.sizes[index]!) < 0.001, `font size ${index}`);
    assert.ok(Math.abs(glyph.matrix[4] - glyphs[0]!.matrix[4] - (sample.x[index]! - sample.x[0]!)) < 0.15, `advance ${index}`);
    assert.equal(glyph.baselineY, glyphs[0]!.baselineY);
  }
  assert.equal(glyphs.slice(20).map(g => g.unicode).join(""), "Second body paragraph.");
});

function assertGlyphPaint(actual: Awaited<ReturnType<typeof convert>>["glyphs"], expected: typeof actual) {
  assert.equal(actual.length, expected.length);
  for (const [index, glyph] of actual.entries()) {
    const other = expected[index]!;
    assert.deepEqual([glyph.unicode, glyph.fontName, glyph.fontSize, glyph.color, glyph.matrix.slice(0, 4)],
      [other.unicode, other.fontName, other.fontSize, other.color, other.matrix.slice(0, 4)]);
    // Explicit font portions complete separately on the native 0.05pt grid.
    assert.ok(Math.abs(glyph.matrix[4] - other.matrix[4]) < 0.051);
    assert.ok(Math.abs(glyph.matrix[5] - other.matrix[5]) < 0.051);
  }
}

const encode = (value: string) => new TextEncoder().encode(value);
const run = (text: string, properties = "", size = 20) => `<w:r><w:rPr><w:rFonts w:ascii="Arial"/><w:sz w:val="${size * 2}"/>${properties}</w:rPr><w:t xml:space="preserve">${text}</w:t></w:r>`;
function table(paragraphs: string, width = 6000, direction = "") {
  return createStoredZipArchive({"word/document.xml": encode(
    '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:tbl><w:tblPr><w:tblLayout w:type="fixed"/></w:tblPr>' +
    `<w:tblGrid><w:gridCol w:w="${width}"/></w:tblGrid><w:tr><w:tc>${direction ? `<w:tcPr><w:textDirection w:val="${direction}"/></w:tcPr>` : ""}${paragraphs}</w:tc></w:tr></w:tbl><w:p>${run("Next", "", 12)}</w:p></w:body></w:document>`)});
}

for (const route of ["command", "sync"] as const) it(`wraps small caps with painted widths and source Unicode offsets (${route})`, async () => {
  const source = "Ww éß ẞ ".repeat(4);
  const actual = await convert(table(`<w:p>${run(source, "<w:smallCaps/>")}${run("Tail", "", 12)}</w:p>`, 2400), route);
  const explicit = await convert(table(`<w:p>${[...source].map(char => run(char.replaceAll("ß", "ẞ").toUpperCase(), "", char === char.toUpperCase() ? 20 : 16)).join("")}${run("Tail", "", 12)}</w:p>`, 2400), route);
  assert.ok(new Set(actual.glyphs.map(g => g.baselineY)).size > 2, "cell wraps");
  assertGlyphPaint(actual.glyphs.filter(g => g.unicode.trim()), explicit.glyphs.filter(g => g.unicode.trim()));
});

for (const route of ["command", "sync"] as const) it(`keeps lowercase-only paragraph height and ordinary neighbors (${route})`, async () => {
  const outputs = [];
  for (const property of ["", "<w:smallCaps/>"]) outputs.push(await convert(table(`<w:p>${run("xyz", property, 24)}</w:p><w:p>${run("Neighbor", "", 12)}</w:p>`), route));
  const [plain, small] = outputs;
  assert.equal(small!.glyphs.map(g => g.unicode).join(""), "XYZNeighborNext");
  assert.ok(small!.glyphs.slice(0, 3).every(g => Math.abs(g.fontSize - 19.2) < 0.001));
  assert.deepEqual(small!.glyphs.map(g => g.baselineY), plain!.glyphs.map(g => g.baselineY));
  assert.deepEqual(small!.paths, plain!.paths, "table geometry");
  assert.deepEqual(small!.glyphs.slice(3).map(({textShow: _textShow, ...glyph}) => glyph), plain!.glyphs.slice(3).map(({textShow: _textShow, ...glyph}) => glyph), "ordinary neighboring paragraphs");
});

for (const route of ["command", "file"] as const)
for (const failure of ["none", "output limit", "cancellation", "storage", "cancel publication"] as const)
it(`keeps table small-caps conversion bounded and atomic on ${failure} (${route})`, async t => {
  const input = table(`<w:p>${run("i ı I İ", '<w:smallCaps/><w:lang w:val="tr-TR"/>', 24)}</w:p>`);
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), previous = encode("existing PDF");
  let painted = false, opened = 0, largestRead = 0, largestWrite = 0;
  const scratch = new Set<unknown>(), read = PagedStorage.prototype.read, write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "read", async function (this: PagedStorage, position: number, length: number) {
    largestRead = Math.max(largestRead, length); return read.call(this, position, length);
  });
  t.mock.method(PagedStorage.prototype, "write", async function (this: PagedStorage, position: number, bytes: Uint8Array) {
    largestWrite = Math.max(largestWrite, bytes.length);
    const text = new TextDecoder().decode(bytes);
    if (text.includes("19.2") && text.includes(" Tf")) {
      painted = true;
      await this.prepare();
      if (failure === "cancellation") controller.abort();
      if (failure === "storage") throw new Error("small-caps storage failed");
    }
    return write.call(this, position, bytes);
  });
  const filesystem = {...fs,
    async createAnonymous(...args: Parameters<NonNullable<typeof fs.createAnonymous>>) {
      const entry = await fs.createAnonymous!(...args); opened++; scratch.add(entry.fh); return entry;
    },
    async release(...args: Parameters<typeof fs.release>) {scratch.delete(args[1]); return fs.release(...args);},
    async publish(...args: Parameters<NonNullable<typeof fs.publish>>) {
      if (failure === "cancel publication") controller.abort();
      return fs.publish!(...args);
    }
  };
  try {
    await writeFuseFile(fs, "/input.docx", input); await writeFuseFile(fs, "/input.pdf", previous);
    let stderr = "";
    const context = {cwd: "/", signal: controller.signal, stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {stderr += new TextDecoder().decode(bytes);}}};
    const options = failure === "output limit" ? {limits: {maxOutputBytes: 10}} : {};
    const args = ["--convert-to", "pdf", "/input.docx"];
    const operation = route === "file" ? runSofficeFileCli(args, {...context, ...options, filesystem})
      : createSofficeCommand(options).execute({...context, fs: filesystem, command: "soffice", env: {}, ...createCommandArguments(args), stdin: toByteSource("")});
    if (failure === "output limit") await assert.rejects(async () => operation, {message: "Output byte limit exceeded"});
    else if (failure === "cancellation" || failure === "cancel publication") await assert.rejects(async () => operation, {name: "AbortError"});
    else {
      assert.equal((await operation).exitCode, failure === "none" ? 0 : 1, stderr);
      if (failure === "storage") assert.ok(stderr.includes("small-caps storage failed"), stderr);
    }
    assert.ok(painted, "small-caps paint reached");
    if (failure === "none") {
      assert.ok(opened > 0, "caller-owned spill storage used");
      const glyphs = PdfDocument.load(await readFuseFile(fs, "/input.pdf")).getPage(0).evaluateDisplayList().glyphs;
      assert.equal(glyphs.map(g => g.unicode).join(""), "İ I I İNext");
    } else assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
    assert.equal(scratch.size, 0, "temporary handles released");
    assert.ok(largestRead <= 16384 && largestWrite <= 16384, `bounded reads/writes: ${largestRead}/${largestWrite}`);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.docx", "input.pdf"]);
  } finally {await fs.destroy();}
});

for (const route of ["command", "sync"] as const) it(`measures vertical table small caps with painted advances (${route})`, async () => {
  const source = "Ww éß ẞ";
  const actual = await convert(table(`<w:p>${run(source, "<w:smallCaps/>")}</w:p>`, 2400, "tbRl"), route);
  const explicit = await convert(table(`<w:p>${[...source].map(char => run(char.replaceAll("ß", "ẞ").toUpperCase(), "", char === char.toUpperCase() ? 20 : 16)).join("")}</w:p>`, 2400, "tbRl"), route);
  assert.deepEqual(actual.paths, explicit.paths, "cell height uses painted advances");
  assertGlyphPaint(actual.glyphs, explicit.glyphs);
});

for (const route of ["command", "sync"] as const)
for (const direction of ["", "tbRl"])
it(`measures Turkish table small caps with source byte offsets (${route}, ${direction || "horizontal"})`, async () => {
  const source = "i ı I İ ".repeat(8);
  const actual = await convert(table(`<w:p>${run(source, '<w:smallCaps/><w:lang w:val="tr-TR"/>')}${run("Tail", "", 12)}</w:p>`, 1600, direction), route);
  const explicit = await convert(table(`<w:p>${[...source].map(char => run(char === "i" ? "İ" : char.toUpperCase(), "", char === char.toUpperCase() ? 20 : 16)).join("")}${run("Tail", "", 12)}</w:p>`, 1600, direction), route);
  assert.deepEqual(actual.paths, explicit.paths, "table geometry");
  if (!direction) assert.ok(new Set(actual.glyphs.map(g => g.baselineY)).size > 2, "cell wraps");
  assertGlyphPaint(actual.glyphs, explicit.glyphs);
});

for (const route of ["command", "sync"] as const)
it(`preserves table border, spacing and scaling with Turkish locale (${route})`, async () => {
  const effects = '<w:smallCaps/><w:bdr w:val="single" w:sz="8" w:space="2" w:color="AA0000"/><w:spacing w:val="10"/><w:w w:val="80"/><w:shd w:fill="FFFF00"/>';
  const outputs = [];
  for (const language of ["en-US", "tr-TR"]) outputs.push(await convert(table(`<w:p>${run("i ı I İ", `${effects}<w:lang w:val="${language}"/>`)}${run("Tail", "", 12)}</w:p>`), route));
  const [english, turkish] = outputs;
  assert.equal(turkish!.glyphs.map(g => g.unicode).join(""), "İ I I İTailNext");
  assert.deepEqual(turkish!.paths, english!.paths);
  assert.deepEqual(turkish!.glyphs.map(g => [g.fontSize, g.matrix]), english!.glyphs.map(g => [g.fontSize, g.matrix]));
});
