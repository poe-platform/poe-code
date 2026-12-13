import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import {test} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli, runSofficeCliSync, runSofficeFileCli} from "./index.js";
import outlines from "./fixtures/docx-table-bidi/outlines.json" with {type: "json"};
import {docxBidiParagraph, docxBidiText} from "./docx-bidi.js";
import reference from "./fixtures/docx-table-bidi/wasm.json" with {type: "json"};

const args = ["--headless", "--convert-to", "pdf", "/input.docx"];
const fixture = async (name: string) => new Uint8Array(await readFile(new URL(`./fixtures/docx-table-bidi/${name}.docx`, import.meta.url)));
// Recorded actual LibreOffice WASM 24.8.8.0.0 from @matbee/libreoffice-converter 2.7.2,
// wrapper b72a3d584bc28c5111afafcf25def7a24fb5fcb0. No native conversion oracle.
for (const route of ["command", "file", "async", "sync"] as const)
for (const name of Object.keys(reference) as (keyof typeof reference)[]) test(`shapes DOCX table ${name} (${route})`, async () => {
  const input = await fixture(name), original = input.slice(), fs = createMemoryFuseFileSystem(), files = new Map([["/input.docx", input]]);
  await writeFuseFile(fs, "/input.docx", input);
  let stderr = "";
  const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {stderr += new TextDecoder().decode(bytes);}}};
  const result = route === "command" ? await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
    ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), ...io})
    : route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...io})
      : route === "sync" ? runSofficeCliSync(args, files) : await runSofficeCli(args, files);
  assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
  assert.deepEqual(files.get("/input.docx"), original);
  assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
  const pdf = PdfDocument.load(route === "async" || route === "sync" ? files.get("/input.pdf")! : await readFuseFile(fs, "/input.pdf"));
  assert.equal(pdf.pageCount, 1);
  const glyphs = pdf.getPage(0).evaluateDisplayList().glyphs;
  const text = name === "latin" ? "ABC" : name === "hebrew" ? "אבג" : name === "arabic" ? "سلام" : name === "wrap" ? "ABC אבג DEF ".repeat(12) : "ABC אבג DEF";
  assert.equal(glyphs.map(g => g.unicode).join("").split(" ").join(""), `Before${text}AfterSecond body paragraph.`.split(" ").join(""));
  assert.ok(glyphs.filter(g => g.unicode.trim()).every(g => g.outline), "all visible characters retain font outlines");
  const visual = (a: {x: number; y: number}, b: {x: number; y: number}) => Math.abs(a.y - b.y) > 1 ? b.y - a.y : a.x - b.x;
  const actual = glyphs.flatMap(g => [...g.unicode].filter(c => c.trim()).map(char => ({char, x: g.matrix[4], y: g.matrix[5], size: g.fontSize, font: g.fontName}))).sort(visual);
  const expected = reference[name].filter(g => g.char.trim()).sort(visual);
  assert.equal(actual.length, expected.length);
  for (let i = 0; i < expected.length; i++) {
    const a = actual[i]!, e = expected[i]!;
    assert.equal(a.char, e.char, `visual glyph ${i}`);
    assert.equal(a.size, e.size, `font size ${i}`);
    assert.ok(a.font.endsWith(e.font), `font ${i}: ${a.font} vs ${e.font}`);
    assert.ok(Math.abs(a.x - e.x) < 0.6, `x ${i} ${a.char}: ${a.x} vs ${e.x}`);
    assert.ok(Math.abs(a.y - e.y) < 0.16, `y ${i} ${a.char}: ${a.y} vs ${e.y}`);
  }
  const complex = glyphs.filter(g => g.fontName.includes("DejaVu") && g.unicode.trim()).sort((a, b) => visual({x: a.matrix[4], y: a.matrix[5]}, {x: b.matrix[4], y: b.matrix[5]}));
  const expectedOutlines = [...outlines[name]].sort(visual);
  assert.equal(complex.length, expectedOutlines.length, "Arabic ligatures and Hebrew glyph counts");
  for (const [i, glyph] of complex.entries()) {
    const segments = glyph.outline!.segments;
    const xs = segments.flatMap(s => ["x", "x1", "x2"].flatMap(k => k in s ? [(s as unknown as Record<string, number>)[k]! - glyph.matrix[4]] : []));
    const ys = segments.flatMap(s => ["y", "y1", "y2"].flatMap(k => k in s ? [(s as unknown as Record<string, number>)[k]! - glyph.matrix[5]] : []));
    for (const [j, value] of [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)].entries())
      assert.ok(Math.abs(value - expectedOutlines[i]!.bounds[j]!) < 0.002, `shaped outline ${i} bound ${j}`);
  }
  const extracted = pdf.extractPages({mode: "raw", wordBreakThreshold: Infinity}).flatMap(p => p.blocks.flatMap(b => b.lines.map(l => l.text))).join("");
  assert.equal(extracted.split(" ").join(""), `Before${text}AfterSecond body paragraph.`.split(" ").join(""));
  await fs.destroy();
});

for (const failure of ["none", "output limit", "storage limit", "cancel storage", "cancel publication"] as const)
test(`bidi table cells preserve bounded storage and atomic output: ${failure}`, async () => {
  // Force backing-store IO beyond both published and current retained caches.
  const input = createStoredZipArchive({...Object.fromEntries(readZipArchiveEntries(await fixture("wrap"))), "padding.bin": new Uint8Array(9 * 1024 * 1024)}), fs = createMemoryFuseFileSystem(), saved = new TextEncoder().encode("previous PDF");
  await writeFuseFile(fs, "/input.docx", input); await writeFuseFile(fs, "/input.pdf", saved);
  const controller = new AbortController(), stopped = new Error(failure);
  const scratch = new Set<unknown>(); let created = 0, closed = 0, writes = 0, largest = 0;
  const createAnonymous = fs.createAnonymous!.bind(fs), release = fs.release.bind(fs), read = fs.read.bind(fs), write = fs.write!.bind(fs), publish = fs.publish!.bind(fs);
  fs.createAnonymous = async (...args) => { const entry = await createAnonymous(...args); scratch.add(entry.fh); created++; return entry; };
  fs.release = async (...args) => { if (scratch.delete(args[1])) closed++; return release(...args); };
  fs.read = async (...args) => { assert.ok(args[3] <= 16384, "bounded caller backing reads"); return read(...args); };
  fs.write = async (...args) => {
    if (scratch.has(args[1])) {
      assert.ok(args[3].length <= 16384, "bounded caller backing writes");
      if (++writes === 8) {
        if (failure === "storage limit") throw stopped;
        if (failure === "cancel storage") controller.abort(stopped);
      }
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
  if (failure === "none") {
    assert.equal((await run()).exitCode, 0);
    assert.ok(largest > 0 && largest <= 16384);
    fs.read = read;
    assert.ok(PdfDocument.load(await readFuseFile(fs, "/input.pdf")).getPage(0).evaluateDisplayList().glyphs.some(g => g.unicode === "א"));
  } else await assert.rejects(run, failure === "output limit" ? /limit/i : (error: unknown) => error === stopped);
  fs.read = read;
  assert.ok(created > 0); assert.equal(closed, created);
  if (failure !== "none") assert.deepEqual(await readFuseFile(fs, "/input.pdf"), saved);
  assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
  assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.docx", "input.pdf"]);
  await fs.destroy();
});

test("table paragraph shaping retains bounded work and cancellation", async () => {
  const encoder = new TextEncoder(), signal = new AbortController().signal;
  const stream = async function* () {for (let i = 0; i < 17; i++) yield encoder.encode("א".repeat(4096));};
  await assert.rejects(docxBidiParagraph(stream, undefined, false, signal), /paragraph working limit/);
  const styles = async function* () {for (let i = 0; i < 65537; i++) yield {start: 0, length: 2, bold: false, italic: false};};
  await assert.rejects(docxBidiParagraph(async function* () {yield encoder.encode("א");}, styles, false, signal), /style working limit/);
  await assert.rejects(docxBidiParagraph(stream, undefined, false, AbortSignal.abort()), {name: "AbortError"});
  assert.throws(() => docxBidiText("א".repeat(65537), [], false, signal), /paragraph working limit/);
});

for (const route of ["async", "sync"] as const) test(`pure-script cells retain paragraph direction and complex font properties (${route})`, async () => {
  const ns = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
  const run = (text: string) => `<w:r><w:rPr><w:rFonts w:ascii="Arial" w:cs="DejaVu Sans"/><w:sz w:val="24"/><w:szCs w:val="40"/><w:bCs/></w:rPr><w:t>${text}</w:t></w:r>`;
  const input = createStoredZipArchive({"word/document.xml": new TextEncoder().encode(`<w:document xmlns:w="${ns}"><w:body><w:tbl><w:tblGrid><w:gridCol w:w="6000"/></w:tblGrid><w:tr><w:tc><w:p><w:pPr><w:bidi/></w:pPr>${run("אבג")}</w:p><w:p><w:pPr><w:bidi w:val="0"/></w:pPr>${run("אבג")}</w:p><w:p>${run("سلام")}</w:p></w:tc></w:tr></w:tbl></w:body></w:document>`)});
  const files = new Map([["/input.docx", input]]);
  const result = route === "sync" ? runSofficeCliSync(args, files) : await runSofficeCli(args, files);
  assert.equal(result.exitCode, 0, result.stderr);
  const glyphs = PdfDocument.load(files.get("/input.pdf")!).getPage(0).evaluateDisplayList().glyphs;
  assert.equal(glyphs.map(g => g.unicode).join(""), "אבגאבגسلام");
  assert.ok(glyphs.every(g => g.fontName.endsWith("DejaVuSans-Bold") && g.fontSize === 20));
  assert.equal(glyphs.length, 9, "Arabic lam-alef is one joined glyph");
  assert.ok(glyphs[0]!.matrix[4] > glyphs[1]!.matrix[4] && glyphs[1]!.matrix[4] > glyphs[2]!.matrix[4]);
  assert.ok(glyphs[2]!.matrix[4] > glyphs[3]!.matrix[4] + 200, "paragraph direction resets within the cell");
  assert.ok(glyphs[0]!.baselineY > glyphs[3]!.baselineY && glyphs[3]!.baselineY > glyphs[6]!.baselineY);
  assert.deepEqual(files.get("/input.docx"), input);
});

test("buffered table cancellation preserves source and previous output", async () => {
  const input = await fixture("wrap"), saved = new TextEncoder().encode("previous PDF");
  const files = new Map([["/input.docx", input], ["/input.pdf", saved]]), controller = new AbortController();
  const cancelled = new Error("cancel table shaping");
  const conversion = runSofficeCli(args, files, "/", {signal: controller.signal});
  controller.abort(cancelled);
  await assert.rejects(conversion, error => error === cancelled);
  assert.deepEqual(files, new Map([["/input.docx", input], ["/input.pdf", saved]]));
});
