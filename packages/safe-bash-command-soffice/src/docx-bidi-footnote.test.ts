import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import {test} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {defaultStorageCacheBytes} from "@poe-code/safe-fs/storage";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli, runSofficeCliSync, runSofficeFileCli} from "./index.js";
import {docxBidiText} from "./docx-bidi.js";
import reference from "./fixtures/docx-bidi-footnote/wasm-metrics.json" with {type: "json"};

const args = ["--headless", "--convert-to", "pdf", "/input.docx"];
const fixture = async (name: keyof typeof reference) => new Uint8Array(await readFile(new URL(`./fixtures/docx-bidi-footnote/${name}.docx`, import.meta.url)));
// Actual LibreOffice WASM, @matbee/libreoffice-converter 2.7.2, wrapper
// b72a3d584bc28c5111afafcf25def7a24fb5fcb0; PDF producer LibreOfficeDev 24.8.8.0.0.
// Fixtures retain document, styles, theme, settings, notes and relationships.
for (const route of ["command", "file", "async", "sync"] as const)
for (const name of Object.keys(reference) as (keyof typeof reference)[]) test(`keeps footnote anchors distinct from literal digits: ${name} (${route})`, async () => {
  const input = await fixture(name), original = input.slice(), fs = createMemoryFuseFileSystem(), files = new Map([["/input.docx", input]]);
  await writeFuseFile(fs, "/input.docx", input);
  let stderr = "";
  const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {stderr += new TextDecoder().decode(bytes);}}};
  const result = route === "command" ? await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
    ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), ...io})
    : route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...io})
      : route === "sync" ? runSofficeCliSync(args, files) : await runSofficeCli(args, files);
  assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
  const buffered = route === "async" || route === "sync";
  assert.deepEqual(files.get("/input.docx"), original);
  assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
  if (!buffered) assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.docx", "input.pdf"]);
  const pdf = PdfDocument.load(buffered ? files.get("/input.pdf")! : await readFuseFile(fs, "/input.pdf"));
  assert.equal(pdf.pageCount, 1);
  const glyphs = pdf.getPage(0).evaluateDisplayList().glyphs;
  const body = glyphs.filter(g => g.baselineY > 697), expected = reference[name].glyphs;
  const marker = body.find(g => g.unicode === "1"), expectedMarker = expected.find(g => g.char === "1");
  assert.equal(!!marker, !!expectedMarker);
  const label = marker ? "1" : "";
  const text = name.includes("latin") ? `Before ${label} After` : name.includes("arabic-after") ? `Before ${label} سلام` : `سلام ${label} After`;
  assert.equal(body.map(g => g.unicode).join(""), text);
  const hasNote = name.startsWith("bidi-object") && !name.includes("noobject");
  const noteText = glyphs.filter(g => g.baselineY < 100).map(g => g.unicode).join("");
  assert.equal(noteText, hasNote ? "1FOOTNOTE MARKER" : "");
  if (marker && expectedMarker) {
    assert.equal(marker.fontSize, 7);
    if (hasNote) assert.ok(Math.abs(marker.baselineY - (792 - expectedMarker.origin[1]!)) < 0.2);
    assert.ok(Math.abs(marker.matrix[4] - expectedMarker.origin[0]!) < 1.5, `marker x=${marker.matrix[4]}, WASM=${expectedMarker.origin[0]}`);
    for (const char of ["B", "A", "س", "م"]) {
      const glyph = body.find(g => g.unicode === char), target = expected.find(g => g.char === char);
      if (glyph && target) assert.equal(glyph.matrix[4] < marker.matrix[4], target.origin[0]! < expectedMarker.origin[0]!, `visual side of ${char}`);
    }
  }
  assert.ok(body.some(g => g.unicode === (name.includes("arabic-after") || name.includes("latin") ? "B" : "A")));
  if (name.includes("arabic")) assert.ok(body.some(g => g.unicode.includes("س")));
  await fs.destroy();
});

for (const direction of ["ltr", "rtl"] as const) test(`shapes multi-digit reference labels independently of their anchor (${direction})`, () => {
  const text = "سلام 12 After", length = new TextEncoder().encode(text).length;
  const style = {start: 9, length: 2, bold: false, italic: false, size: 7, footnoteReference: true};
  const shaped = docxBidiText(text, [style], false, new AbortController().signal, direction)!;
  const line = shaped.line(0, length), digits = line.glyphs.filter(g => g.style === style);
  assert.deepEqual(digits.map(g => g.unicode), ["1", "2"]);
  assert.ok(digits[0]!.x < digits[1]!.x, "label keeps its own left-to-right direction");
  assert.ok(digits.every(g => g.size === 7 && !g.actualText?.includes("\ufffc")));
  const label = shaped.line(9, 11);
  assert.equal(label.text, "12");
  assert.equal(label.glyphs.length, 2);
  assert.equal(label.glyphs.reduce((sum, glyph) => sum + glyph.advance, 0), shaped.widthAt(9) + shaped.widthAt(10));
  const signal = new AbortController().signal;
  assert.throws(() => docxBidiText("سلام".repeat(16385), [style], false, signal), /paragraph working limit/);
  assert.throws(() => docxBidiText(text, Array.from({length: 65537}, () => style), false, signal), /style working limit/);
  assert.throws(() => docxBidiText(text, [style], false, AbortSignal.abort()), {name: "AbortError"});
});

for (const failure of ["none", "output limit", "storage failure", "cancel storage", "cancel publication"] as const)
test(`footnote anchors preserve bounded storage and atomic output: ${failure}`, async () => {
  const source = await fixture("bidi-object-footnote-arabic-ltr");
  // Force input storage past its cache without changing document layout.
  const input = createStoredZipArchive({...Object.fromEntries(readZipArchiveEntries(source)), "padding.bin": new Uint8Array(defaultStorageCacheBytes + 64 * 1024)});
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

test("buffered cancellation preserves footnote source and previous output", async () => {
  const input = await fixture("bidi-object-footnote-arabic-ltr"), saved = new TextEncoder().encode("previous PDF"), files = new Map([["/input.docx", input], ["/input.pdf", saved]]);
  const controller = new AbortController(), cancelled = new Error("cancel footnote anchor conversion");
  const conversion = runSofficeCli(args, files, "/", {signal: controller.signal});
  controller.abort(cancelled);
  await assert.rejects(conversion, error => error === cancelled);
  assert.deepEqual(files, new Map([["/input.docx", input], ["/input.pdf", saved]]));
});
