import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import {test} from "node:test";
import {PdfDocument, parseTrueTypeFont} from "@poe-code/pdf-ast";
import {docxEmbeddedFont} from "./docx-pdf-font.js";
import {createMemoryFuseFileSystem, readFuseFile, readFuseDirectory, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli, runSofficeCliSync, runSofficeFileCli} from "./index.js";
import {docxBidiText} from "./docx-bidi.js";
import reference from "./fixtures/docx-bidi-tabs/wasm-metrics.json" with {type: "json"};

const latinFont = parseTrueTypeFont(docxEmbeddedFont("Regular", "Arial").bytes);
const args = ["--headless", "--convert-to", "pdf", "/input.docx"];
type Route = "command" | "file" | "async" | "sync";
async function convert(input: Uint8Array, route: Route) {
  const original = input.slice(), fs = createMemoryFuseFileSystem(), files = new Map([["/input.docx", input]]);
  try {
    await writeFuseFile(fs, "/input.docx", input);
    let stderr = "";
    const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {stderr += new TextDecoder().decode(bytes);}}};
    const result = route === "sync" ? runSofficeCliSync(args, files) : route === "async" ? await runSofficeCli(args, files)
      : route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...io})
        : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args),
          signal: new AbortController().signal, stdin: toByteSource(""), ...io});
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
    const output = route === "sync" || route === "async" ? files.get("/input.pdf")! : await readFuseFile(fs, "/input.pdf");
    const pdf = PdfDocument.load(output), glyphs = pdf.getPage(0).evaluateDisplayList().glyphs;
    assert.equal(pdf.pageCount, 1);
    assert.deepEqual(files.get("/input.docx"), original);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
    if (route === "command" || route === "file") assert.deepEqual((await readFuseDirectory(fs, "/")).map(e => new TextDecoder().decode(e.name)).sort(), ["input.docx", "input.pdf"]);
    return glyphs;
  } finally {await fs.destroy();}
}

// Recorded LibreOffice WASM 24.8.8.0.0, @matbee/libreoffice-converter 2.7.2,
// wrapper b72a3d584bc28c5111afafcf25def7a24fb5fcb0,
// core d1c9e0e4e1ddeb24fe8f93e56860b3765043f8b1. No reference runtime in tests.
// Sync and file cover both renderers; shared wrappers retain LTR and RTL tab controls.
for (const route of ["command", "file", "async", "sync"] as const)
for (const [name, expected] of Object.entries(reference))
if (route === "sync" || route === "file" || name === "bidi-tabs-next-ltr-latin-left" || name === "bidi-tabs-next-rtl-arabic-right")
test(`explicit shaped tabs: ${name} (${route})`, async () => {
  const input = new Uint8Array(await readFile(new URL(`./fixtures/docx-bidi-tabs/${name}.docx`, import.meta.url)));
  const glyphs = await convert(input, route);
  const arabic = name.includes("arabic");
  assert.equal(glyphs.map(g => g.unicode).join(""), arabic ? "سلامعالم" : "BeforeAfter");
  for (const [key, char] of [["before", arabic ? "س" : "B"], ["after", arabic ? "ع" : "A"]] as const) {
    const glyph = glyphs.find(g => g.unicode === char)!, target = expected[key];
    assert.ok(Math.abs(glyph.matrix[4] - target.x) < 0.31, `${key} x=${glyph.matrix[4]}, expected ${target.x}`);
    assert.ok(Math.abs(glyph.baselineY - target.y) < 0.1);
    assert.equal(glyph.fontName.split("+").at(-1), target.font);
    assert.equal(glyph.fontSize, target.size);
    assert.ok(glyph.outline);
  }
  assert.equal(new Set(glyphs.map(g => g.baselineY)).size, 1);
});

function document(direction: "ltr" | "rtl", alignment: string, text: string, stops = [2400, 4800], indent = "") {
  return createStoredZipArchive({"word/document.xml": new TextEncoder().encode(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:pPr><w:bidi w:val="${direction === "rtl" ? 1 : 0}"/><w:tabs>${stops.map(position => `<w:tab w:val="${alignment}" w:pos="${position}"/>`).join("")}</w:tabs>${indent}</w:pPr><w:r><w:rPr><w:rFonts w:ascii="Arial" w:hAnsi="Arial" w:cs="DejaVu Sans"/><w:sz w:val="24"/><w:szCs w:val="24"/></w:rPr><w:t>${text.replaceAll("\t", "</w:t><w:tab/><w:t>").replaceAll("\n", "</w:t><w:br/><w:t>")}</w:t></w:r></w:p><w:sectPr><w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:left="1440" w:right="1440" w:top="1440" w:bottom="1440"/></w:sectPr></w:body></w:document>`)});
}

for (const route of ["command", "file", "async", "sync"] as const)
for (const direction of ["ltr", "rtl"] as const)
for (const alignment of ["left", "right"]) {
  if (route !== "sync" && route !== "file" && (direction !== "rtl" || alignment !== "right")) continue;
  test(`two shaped tabs measure full following spans and reset after breaks (${route}, ${direction}, ${alignment})`, async () => {
    const glyphs = await convert(document(direction, alignment, "سلام\tOne two\tEnd\nسلام\tAgain"), route);
    assert.equal(glyphs.map(g => g.unicode).join(""), "سلامOne twoEndسلامAgain");
    const firstLine = glyphs.filter(g => g.baselineY === glyphs[0]!.baselineY);
    const after = firstLine.slice(3, 10), end = firstLine.slice(10);
    const secondLine = glyphs.filter(g => g.baselineY !== glyphs[0]!.baselineY).slice(3);
    for (const [span, stop] of [[after, 120], [end, 240], [secondLine, 120]] as const) {
      const left = Math.min(...span.map(g => g.matrix[4])), right = Math.max(...span.map(g => g.matrix[4] + g.advanceWidth));
      // RTL alignment allocates an inclusive twip; rounding the shaped
      // width leaves at most half a twip around that tab anchor.
      // Latin glyphs still paint one device pixel left of the layout anchor.
      const anchor = direction === "rtl" ? alignment === "left" ? right : left : alignment === "left" ? left : right;
      assert.ok(Math.abs(anchor - (direction === "rtl" ? 539.95 - stop : 72.1 + stop)) < (direction === "rtl" ? 0.0251 : 0.02), `anchor ${anchor} at ${stop}`);
    }
    assert.equal(new Set(glyphs.map(g => g.baselineY)).size, 2);
  });

  test(`shaped tabs survive wrapping and continuation indents (${route}, ${direction}, ${alignment})`, async () => {
    const text = "سلام\t" + "word ".repeat(30) + "End";
    const glyphs = await convert(document(direction, alignment, text, [5760], '<w:ind w:left="720" w:firstLine="360"/>'), route);
    assert.equal(glyphs.map(g => g.unicode).join("").replaceAll(" ", ""), text.replaceAll("\t", "").replaceAll(" ", ""));
    const baselines = [...new Set(glyphs.map(g => g.baselineY))];
    assert.ok(baselines.length > 1);
    const first = glyphs.filter(g => g.baselineY === baselines[0]).slice(3);
    if (alignment === "left") {
      // The tab allocates logical advances; signed PDF paint quantization can
      // move the last Latin glyph without moving the span origin or tab.
      const anchor = direction === "rtl" ? first[0]!.matrix[4] + first.reduce((sum, glyph) => sum + latinFont.getAdvanceWidthUnits(latinFont.getGlyphId(glyph.unicode.codePointAt(0)!)) * 12 / latinFont.unitsPerEm, 0) : Math.min(...first.map(g => g.matrix[4]));
      assert.ok(Math.abs(anchor - (direction === "rtl" ? 251.95 : 360.1)) < (direction === "rtl" ? 0.0251 : 0.02), `wrapped tab anchor ${anchor}`);
    }
    const continuation = glyphs.filter(g => g.baselineY === baselines[1]);
    const edge = direction === "rtl" ? continuation[0]!.matrix[4] + continuation.reduce((sum, glyph) => sum + latinFont.getAdvanceWidthUnits(latinFont.getGlyphId(glyph.unicode.codePointAt(0)!)) * 12 / latinFont.unitsPerEm, 0) : Math.min(...continuation.map(g => g.matrix[4]));
    assert.ok(Math.abs(edge - (direction === "rtl" ? 503.95 : 108.1)) < (direction === "rtl" ? 0.0251 : 0.02), `continuation edge ${edge}`);
    assert.ok(glyphs.every(g => g.matrix[4] >= 72 && g.matrix[4] + g.advanceWidth <= 540.01));
  });
}

for (const failure of ["none", "output limit", "storage failure", "cancel storage", "cancel publication"] as const)
test(`shaped tabs preserve bounded storage and atomic output: ${failure}`, async () => {
  const source = document("rtl", "right", "سلام\tOne two\tEnd");
  // Force input storage past its cache without changing document layout.
  const input = createStoredZipArchive({...Object.fromEntries(readZipArchiveEntries(source)), "padding.bin": new Uint8Array(9 * 1024 * 1024)});
  const fs = createMemoryFuseFileSystem(), saved = new TextEncoder().encode("previous PDF");
  await writeFuseFile(fs, "/input.docx", input); await writeFuseFile(fs, "/input.pdf", saved);
  const controller = new AbortController(), stopped = new Error(failure);
  const scratch = new Set<unknown>(); let created = 0, closed = 0, largest = 0;
  const createAnonymous = fs.createAnonymous!.bind(fs), release = fs.release.bind(fs), read = fs.read.bind(fs), write = fs.write!.bind(fs), publish = fs.publish!.bind(fs);
  fs.createAnonymous = async (...args) => {const entry = await createAnonymous(...args); scratch.add(entry.fh); created++; return entry;};
  fs.release = async (...args) => {if (scratch.delete(args[1])) closed++; return release(...args);};
  fs.read = async (...args) => {assert.ok(args[3] <= 16384, "bounded backing reads"); return read(...args);};
  fs.write = async (...args) => {
    if (scratch.has(args[1])) {
      assert.ok(args[3].length <= 16384, "bounded backing writes");
      if (failure === "storage failure") throw stopped;
      if (failure === "cancel storage") controller.abort(stopped);
    }
    return write(...args);
  };
  fs.publish = async (parent, name, chunks, options) => publish(parent, name, (async function* () {
    for await (const bytes of chunks) {
      largest = Math.max(largest, bytes.length);
      if (failure === "cancel publication") controller.abort(stopped);
      yield bytes;
    }
  })(), options);
  const run = () => runSofficeFileCli(args, {filesystem: fs, signal: controller.signal,
    limits: failure === "output limit" ? {maxOutputBytes: 1000} : {}, stdout: {async write() {}}, stderr: {async write() {}}});
  try {
    if (failure === "none") {
      assert.equal((await run()).exitCode, 0);
      assert.ok(largest > 0 && largest <= 16384);
    } else await assert.rejects(run, failure === "output limit" ? /limit/i : (error: unknown) => error === stopped);
    fs.read = read;
    assert.ok(created > 0); assert.equal(closed, created); assert.equal(scratch.size, 0);
    if (failure !== "none") assert.deepEqual(await readFuseFile(fs, "/input.pdf"), saved);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.docx", "input.pdf"]);
  } finally {await fs.destroy();}
});

test("buffered cancellation preserves tabbed source and previous output", async () => {
  const input = document("ltr", "left", "سلام\tAfter"), saved = Uint8Array.of(1, 2, 3);
  const files = new Map([["/input.docx", input], ["/input.pdf", saved]]);
  const controller = new AbortController(), cancelled = new Error("cancel tab conversion");
  const conversion = runSofficeCli(args, files, "/", {signal: controller.signal});
  controller.abort(cancelled);
  await assert.rejects(conversion, error => error === cancelled);
  assert.deepEqual(files, new Map([["/input.docx", input], ["/input.pdf", saved]]));
});

test("tab shaping keeps paragraph bounds and responds to cancellation during line layout", () => {
  const controller = new AbortController(), text = "سلام\tAfter";
  const style = {start: 0, length: new TextEncoder().encode(text).length, bold: false, italic: false};
  assert.throws(() => docxBidiText(text.repeat(6554), [style], false, controller.signal), /paragraph working limit/);
  assert.throws(() => docxBidiText(text, Array.from({length: 65537}, () => style), false, controller.signal), /style working limit/);
  const paragraph = docxBidiText(text, [style], false, controller.signal)!;
  controller.abort();
  assert.throws(() => paragraph.line(0, style.length, 400, new Map([[8, 144]])), {name: "AbortError"});
});
