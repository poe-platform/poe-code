import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { PagedStorage } from "@poe-code/safe-fs/storage";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli, runSofficeCliSync, runSofficeFileCli } from "./index.js";

import { docxBidiText } from "./docx-bidi.js";

type Route = "sync" | "async" | "file" | "command";
const encode = (text: string) => new TextEncoder().encode(text);
const fixture = (name: string) => new Uint8Array(readFileSync(new URL(`./fixtures/docx-note-circle/${name}.docx`, import.meta.url)));
// Supplied LibreOffice WASM 24.8.8.0 PDFs, @matbee/libreoffice-converter 2.7.2,
// source d1c9e0e4e1ddeb24fe8f93e56860b3765043f8b1. Each marker includes its
// following body glyph so the comparison also checks horizontal advancement.
const recorded = JSON.parse(readFileSync(new URL("./fixtures/docx-note-circle/wasm.json", import.meta.url), "utf8")) as {
  name: string; pages: number; text: string; markers: {offset: number; glyphs: [string, number, number, number][]}[];
}[];

async function convert(input: Uint8Array, route: Route, success = true) {
  const original = input.slice(), previous = encode("previous PDF"), files = new Map([["/input.docx", input], ["/input.pdf", previous]]);
  const fs = createMemoryFuseFileSystem(), args = ["--headless", "--convert-to", "pdf", "/input.docx"];
  let stderr = "";
  const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {stderr += new TextDecoder().decode(bytes);}}};
  try {
    await writeFuseFile(fs, "/input.docx", input); await writeFuseFile(fs, "/input.pdf", previous);
    const result = route === "sync" ? runSofficeCliSync(args, files) : route === "async" ? await runSofficeCli(args, files)
      : route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...io})
      : await createSofficeCommand().execute({fs, cwd: "/", signal: new AbortController().signal, command: "soffice", env: {}, ...createCommandArguments(args), stdin: toByteSource(""), ...io});
    const diagnostic = "stderr" in result ? result.stderr : stderr;
    assert.equal(result.exitCode, success ? 0 : 1, diagnostic);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
    assert.deepEqual(files.get("/input.docx"), original);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.docx", "input.pdf"]);
    const output = route === "sync" || route === "async" ? files.get("/input.pdf")! : await readFuseFile(fs, "/input.pdf");
    if (!success) {
      assert.ok(diagnostic.includes("settings: numFmt"), diagnostic);
      assert.deepEqual(output, previous); return;
    }
    return PdfDocument.load(output);
  } finally { await fs.destroy(); }
}

for (const route of ["sync", "async", "file", "command"] as const) {
  for (const sample of recorded) it(`matches recorded circled note labels: ${sample.name} (${route})`, async () => {
    const pdf = (await convert(fixture(sample.name), route))!;
    assert.equal(pdf.pageCount, sample.pages);
    const glyphs = pdf.getPage(0).evaluateDisplayList().glyphs;
    assert.equal(glyphs.map(g => g.unicode).join(""), sample.text);
    for (const marker of sample.markers) for (const [index, [char, x, y, size]] of marker.glyphs.entries()) {
      const glyph = glyphs[marker.offset + index]!;
      assert.equal(glyph.unicode, char);
      assert.ok(glyph.outline?.segments.length, `${char} has a visible reference outline`);
      assert.equal(glyph.fontSize, size);
      assert.ok(Math.abs(glyph.matrix[4] - x) < 0.2, `${char} x: ${glyph.matrix[4]} versus ${x}`);
      assert.ok(Math.abs(glyph.baselineY - y) < 0.2, `${char} baseline: ${glyph.baselineY} versus ${y}`);
    }
  });
  for (const kind of ["footnote", "endnote"] as const) {
    it(`inherits decimalEnclosedCircle ${kind} settings and respects section precedence (${route})`, async () => {
      const input = fixture(`note-format-next-${kind}-decimalEnclosedCircle-9`), entries = readZipArchiveEntries(input);
      const properties = `<w:${kind}Pr><w:numFmt w:val="decimalEnclosedCircle"/><w:numStart w:val="9"/></w:${kind}Pr>`;
      const document = new TextDecoder().decode(entries.get("word/document.xml"));
      const settings = new TextDecoder().decode(entries.get("word/settings.xml"));
      const expected = (await convert(input, route))!.getPage(0).evaluateDisplayList();
      entries.set("word/document.xml", encode(document.replace(properties, "")));
      entries.set("word/settings.xml", encode(settings.replace("</w:settings>", properties + "</w:settings>")));
      const inherited = (await convert(createStoredZipArchive(Object.fromEntries(entries)), route))!;
      assert.deepEqual(inherited.getPage(0).evaluateDisplayList(), expected);
      entries.set("word/document.xml", encode(document));
      entries.set("word/settings.xml", encode(settings.replace("</w:settings>", `<w:${kind}Pr><w:numFmt w:val="upperRoman"/><w:numStart w:val="1"/></w:${kind}Pr></w:settings>`)));
      const overridden = (await convert(createStoredZipArchive(Object.fromEntries(entries)), route))!;
      assert.deepEqual(overridden.getPage(0).evaluateDisplayList(), expected);
      entries.set("word/settings.xml", encode(settings.replace("</w:settings>", properties + "</w:settings>")));
      entries.set("word/document.xml", encode(document.replace('w:val="decimalEnclosedCircle"', 'w:val="decimal"')));
      const decimal = (await convert(createStoredZipArchive(Object.fromEntries(entries)), route))!;
      assert.equal(decimal.getPage(0).evaluateDisplayList().glyphs.map(g => g.unicode).join(""),
        "Before 9after.Before 10after.Second body paragraph.9Before Abc xyz AfterSecond paragraph10Before Note two AfterSecond paragraph");
    });
    for (const location of ["section", "settings"] as const) it(`rejects unknown ${kind} formats in ${location} before replacing output (${route})`, async () => {
      const entries = readZipArchiveEntries(fixture(`note-format-next-${kind}-decimalEnclosedCircle-1`));
      const part = location === "section" ? "word/document.xml" : "word/settings.xml";
      const xml = new TextDecoder().decode(entries.get(part));
      entries.set(part, encode(location === "section" ? xml.replace('w:val="decimalEnclosedCircle"', 'w:val="decimalEnclosedCircleExtra"')
        : xml.replace("</w:settings>", `<w:${kind}Pr><w:numFmt w:val="decimalEnclosedCircleExtra"/></w:${kind}Pr></w:settings>`)));
      await convert(createStoredZipArchive(Object.fromEntries(entries)), route, false);
    });
  }
}

for (const route of ["file", "command"] as const)
for (const kind of ["footnote", "endnote"] as const)
for (const failure of ["none", "storage", "cancel publication", "output limit"] as const)
it(`decimalEnclosedCircle ${kind} retains bounded storage and atomic output: ${failure} (${route})`, async t => {
  const input = fixture(`note-format-next-${kind}-decimalEnclosedCircle-20`), fs = createMemoryFuseFileSystem();
  const previous = encode("previous PDF"), controller = new AbortController(), stopped = new Error(failure);
  const read = PagedStorage.prototype.read, write = PagedStorage.prototype.write;
  let reads = 0, writes = 0, published = 0;
  t.mock.method(PagedStorage.prototype, "read", async function (this: PagedStorage, position: number, length: number) {
    assert.ok(length <= 16384); reads++;
    return read.call(this, position, length);
  });
  t.mock.method(PagedStorage.prototype, "write", async function (this: PagedStorage, position: number, bytes: Uint8Array) {
    assert.ok(bytes.length <= 16384);
    if (++writes === 8 && failure === "storage") throw stopped;
    return write.call(this, position, bytes);
  });
  const publish = fs.publish!.bind(fs);
  try {
    await writeFuseFile(fs, "/input.docx", input); await writeFuseFile(fs, "/input.pdf", previous);
    fs.publish = async (parent, name, chunks, options) => publish(parent, name, (async function* () {
      for await (const bytes of chunks) {
        assert.ok(bytes.length <= 16384); published++;
        if (failure === "cancel publication") controller.abort(stopped);
        yield bytes;
      }
    })(), options);
    const args = ["--convert-to", "pdf", "/input.docx"], limits = failure === "output limit" ? {maxOutputBytes: 10} : {};
    const io = {stdout: {async write() {}}, stderr: {async write() {}}};
    const operation = async () => route === "file" ? runSofficeFileCli(args, {filesystem: fs, signal: controller.signal, limits, ...io})
      : createSofficeCommand({limits}).execute({fs, signal: controller.signal, command: "soffice", cwd: "/", env: {}, ...createCommandArguments(args), stdin: toByteSource(""), ...io});
    if (failure === "none") {
      assert.equal((await operation()).exitCode, 0);
      assert.ok(reads > 0 && writes > 0 && published > 0);
      assert.ok(PdfDocument.load(await readFuseFile(fs, "/input.pdf")).getPage(0).extractText().includes("㉑"));
    } else {
      if (failure === "storage") { assert.equal((await operation()).exitCode, 1); assert.equal(writes, 8); }
      else await assert.rejects(operation, failure === "output limit" ? {message: "Output byte limit exceeded"} : (error: unknown) => error === stopped);
      assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
    }
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.docx", "input.pdf"]);
  } finally { await fs.destroy(); }
});

for (const kind of ["footnote", "endnote"] as const)
for (const [start, labels] of [[35, ["㉟", "㊱"]], [50, ["㊿", "51"]], [2147483647, ["2147483647", "2147483648"]]] as const)
it(`keeps ${kind} circle table transitions and decimal fallback at ${start}`, async () => {
  const entries = readZipArchiveEntries(fixture(`note-format-next-${kind}-decimalEnclosedCircle-1`));
  entries.set("word/document.xml", encode(new TextDecoder().decode(entries.get("word/document.xml")).replace('<w:numStart w:val="1"/>', `<w:numStart w:val="${start}"/>`)));
  const pdf = (await convert(createStoredZipArchive(Object.fromEntries(entries)), "sync"))!;
  assert.equal(pdf.pageCount, 1);
  assert.equal(pdf.getPage(0).evaluateDisplayList().glyphs.map(g => g.unicode).join(""),
    `Before ${labels[0]}after.Before ${labels[1]}after.Second body paragraph.${labels[0]}Before Abc xyz AfterSecond paragraph${labels[1]}Before Note two AfterSecond paragraph`);
});

it("bounds circled fallback glyph/style work and honors cancellation", () => {
  const signal = new AbortController().signal;
  assert.throws(() => docxBidiText("㉑".repeat(65537), [], false, signal), /paragraph working limit/);
  assert.throws(() => docxBidiText("㉑", Array.from({length: 65537}, () => ({start: 0, length: 3, bold: false, italic: false})), false, signal), /style working limit/);
  assert.throws(() => docxBidiText("㉑", [], false, AbortSignal.abort()), {name: "AbortError"});
});

for (const kind of ["footnote", "endnote"] as const)
it(`keeps the regular circle fallback for bold italic ${kind} references`, async () => {
  const entries = readZipArchiveEntries(fixture(`note-format-next-${kind}-decimalEnclosedCircle-20`));
  entries.set("word/document.xml", encode(new TextDecoder().decode(entries.get("word/document.xml"))
    .replaceAll(`<w:r><w:${kind}Reference`, `<w:r><w:rPr><w:b/><w:i/></w:rPr><w:${kind}Reference`)));
  const pdf = (await convert(createStoredZipArchive(Object.fromEntries(entries)), "sync"))!;
  assert.equal(pdf.pageCount, 1);
  const glyphs = pdf.getPage(0).evaluateDisplayList().glyphs;
  assert.equal(glyphs.filter(g => g.unicode === "㉑").length, 2);
  assert.ok(glyphs.filter(g => g.unicode === "㉑").every(g => g.outline?.segments.length));
});
