import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import {test} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli, runSofficeCliSync, runSofficeFileCli} from "./index.js";
import {docxBidiText} from "./docx-bidi.js";
import {docxEmbeddedFont} from "./docx-pdf-font.js";
import arabicReference from "./fixtures/docx-hebrew-space/arabic-metrics.json" with {type: "json"};
import reference from "./fixtures/docx-hebrew-space/wasm-metrics.json" with {type: "json"};

const args = ["--headless", "--convert-to", "pdf", "/input.docx"];
const fixture = async (name: keyof typeof reference) => new Uint8Array(await readFile(new URL(`./fixtures/docx-hebrew-space/${name}.docx`, import.meta.url)));
// Actual LibreOffice WASM 24.8.8.0.0, @matbee/libreoffice-converter 2.7.2,
// wrapper b72a3d584bc28c5111afafcf25def7a24fb5fcb0,
// core d1c9e0e4e1ddeb24fe8f93e56860b3765043f8b1. Keep compact painted metrics.
function appearance(bytes: Uint8Array, name: keyof typeof reference) {
  const pdf = PdfDocument.load(bytes);
  assert.equal(pdf.pageCount, 1);
  const glyphs = pdf.getPage(0).evaluateDisplayList().glyphs;
  assert.equal(glyphs.map(g => g.unicode).join(""), name.endsWith("nospace") ? "ABCאבגDEF" : "ABC אבג DEF", "logical source text");
  const actual = [...glyphs].sort((a, b) => a.matrix[4] - b.matrix[4]);
  const expected = [...reference[name]].sort((a, b) => a.x - b.x);
  assert.deepEqual(actual.map(g => g.unicode), expected.map(g => g.text), "RTL visual order");
  for (let i = 0; i < actual.length; i++) {
    const glyph = actual[i]!, target = expected[i]!;
    assert.equal(glyph.fontName.split("+").at(-1), target.font, `${name} glyph ${i} font`);
    assert.equal(glyph.fontSize, target.size, `${name} glyph ${i} size`);
    assert.ok(Math.abs(glyph.advanceWidth - target.advance) < 0.025, `${name} glyph ${i} advance`);
    assert.ok(Math.abs(glyph.matrix[4] - target.x) < 0.26, `${name} glyph ${i} x=${glyph.matrix[4]}, expected ${target.x}`);
    assert.ok(Math.abs(glyph.baselineY - target.y) < 0.1, `${name} glyph ${i} baseline`);
    if (glyph.unicode !== " ") assert.ok(glyph.outline);
  }
}

// Sync and file cover both renderers; shared wrappers retain LTR and RTL space controls.
for (const route of ["command", "file", "async", "sync"] as const)
for (const name of Object.keys(reference) as (keyof typeof reference)[])
if (route === "sync" || route === "file" || name === "ltr-size24" || name === "rtl-size24")
test(`Hebrew neutral space matches WASM: ${name} (${route})`, async () => {
  const input = await fixture(name), original = input.slice(), fs = createMemoryFuseFileSystem(), files = new Map([["/input.docx", input]]);
  try {
    await writeFuseFile(fs, "/input.docx", input);
    let stderr = "";
    const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {stderr += new TextDecoder().decode(bytes);}}};
    const result = route === "sync" ? runSofficeCliSync(args, files) : route === "async" ? await runSofficeCli(args, files)
      : route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...io})
        : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args),
          signal: new AbortController().signal, stdin: toByteSource(""), ...io});
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
    appearance(route === "sync" || route === "async" ? files.get("/input.pdf")! : await readFuseFile(fs, "/input.pdf"), name);
    assert.deepEqual(files.get("/input.docx"), original);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
  } finally {await fs.destroy();}
});

for (const repeats of [1, 5] as const) test(`RTL spaces do not accumulate Arabic position drift over ${repeats} repeats`, async () => {
  const input = new Uint8Array(await readFile(new URL(`./fixtures/docx-hebrew-space/arabic-${repeats}.docx`, import.meta.url)));
  const original = input.slice(), files = new Map([["/input.docx", input]]);
  assert.equal(runSofficeCliSync(args, files).exitCode, 0);
  const glyphs = PdfDocument.load(files.get("/input.pdf")!).getPage(0).evaluateDisplayList().glyphs;
  assert.equal(glyphs.map(g => g.unicode).join(""), `${"سلام ABC ".repeat(repeats)} After`);
  const actual = [...glyphs].sort((a, b) => a.matrix[4] - b.matrix[4]);
  const expected = [...arabicReference[repeats]].sort((a, b) => a.x - b.x);
  assert.deepEqual(actual.map(g => g.unicode), expected.map(g => g.text));
  for (let i = 0; i < actual.length; i++) {
    const glyph = actual[i]!, target = expected[i]!;
    assert.equal(glyph.fontName.split("+").at(-1), target.font);
    assert.equal(glyph.fontSize, target.size);
    assert.ok(Math.abs(glyph.advanceWidth - target.advance) < 0.025);
    // The final Latin portion has an independent kerning difference; compare
    // the RTL spaces and the following "After" that exposed cumulative drift.
    if (target.font === "DejaVuSans") assert.ok(Math.abs(glyph.matrix[4] - target.x) < 0.3);
  }
  const after = glyphs.slice(-5), targetAfter = expected.find(g => g.text === "f")!;
  assert.equal(after.map(g => g.unicode).join(""), "After");
  assert.ok(Math.abs(after[1]!.matrix[4] - targetAfter.x) < 0.15);
  assert.deepEqual(files.get("/input.docx"), original);
});

test("resolved RTL spaces retain Hebrew oblique metrics and leave Latin-only spaces Western", () => {
  for (const text of ["ABC DEF", "ABC אבג DEF"]) {
    const length = new TextEncoder().encode(text).length;
    const style = {start: 0, length, bold: false, italic: false, fontFamily: "Arial", fontFamilyCs: "DejaVu Sans", size: 12, sizeCs: 24, italicCs: true} as const;
    const shaped = docxBidiText(text, [style], false, new AbortController().signal, "rtl")!;
    const font = text.includes("א") ? docxEmbeddedFont("UnicodeItalic", "Arial") : docxEmbeddedFont("Regular", "Arial");
    for (const glyph of shaped.line(0, length).glyphs.filter(g => g.unicode === " ")) {
      assert.equal(glyph.font, font);
      assert.equal(glyph.size, text.includes("א") ? 24 : 12);
      assert.equal(glyph.skew, 0);
    }
  }
});

test("RTL space shaping remains bounded and cancellable, including reshaping lines", () => {
  const text = "ABC אבג DEF", length = new TextEncoder().encode(text).length;
  const style = {start: 0, length, bold: false, italic: false, size: 12, sizeCs: 24};
  const controller = new AbortController();
  assert.throws(() => docxBidiText(text.repeat(6554), [style], false, controller.signal, "rtl"), /paragraph working limit/);
  assert.throws(() => docxBidiText(text, Array.from({length: 65537}, () => style), false, controller.signal, "rtl"), /style working limit/);
  const shaped = docxBidiText(text, [style], false, controller.signal, "rtl")!;
  const line = shaped.line(0, length);
  let width = 0;
  for (let byte = 0; byte < length; byte++) width += shaped.widthAt(byte);
  assert.ok(Math.abs(width - line.width) < 1e-8, "wrapping and painting use the same CTL space advances");
  controller.abort();
  assert.throws(() => shaped.line(0, length), {name: "AbortError"});
  assert.throws(() => docxBidiText(text, [style], false, controller.signal, "rtl"), {name: "AbortError"});
});

for (const failure of ["none", "output limit", "cancel storage", "cancel publication"] as const)
test(`RTL neutral spaces preserve bounded storage and atomic output: ${failure}`, async () => {
  const source = await fixture("rtl-size24");
  const input = createStoredZipArchive({...Object.fromEntries(readZipArchiveEntries(source)), "padding.bin": new Uint8Array(9 * 1024 * 1024)});
  const fs = createMemoryFuseFileSystem(), saved = new TextEncoder().encode("previous PDF"), controller = new AbortController(), stopped = new Error(failure);
  await writeFuseFile(fs, "/input.docx", input); await writeFuseFile(fs, "/input.pdf", saved);
  const scratch = new Set<unknown>(); let created = 0, closed = 0, largest = 0;
  const createAnonymous = fs.createAnonymous!.bind(fs), release = fs.release.bind(fs), read = fs.read.bind(fs), write = fs.write!.bind(fs), publish = fs.publish!.bind(fs);
  fs.createAnonymous = async (...args) => {const entry = await createAnonymous(...args); scratch.add(entry.fh); created++; return entry;};
  fs.release = async (...args) => {if (scratch.delete(args[1])) closed++; return release(...args);};
  fs.read = async (...args) => {assert.ok(args[3] <= 16384, "bounded backing reads"); return read(...args);};
  fs.write = async (...args) => {
    if (scratch.has(args[1])) {
      assert.ok(args[3].length <= 16384, "bounded backing writes");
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
    if (failure === "none") appearance(await readFuseFile(fs, "/input.pdf"), "rtl-size24");
    else assert.deepEqual(await readFuseFile(fs, "/input.pdf"), saved);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.docx", "input.pdf"]);
  } finally {await fs.destroy();}
});
