import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {readFile} from "node:fs/promises";
import {test} from "node:test";
import {PdfDocument, encodePng} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli, runSofficeCliSync, runSofficeFileCli} from "./index.js";
import {docxBidiText} from "./docx-bidi.js";
import reference from "./fixtures/docx-bidi-image/wasm-metrics.json" with {type: "json"};

const args = ["--headless", "--convert-to", "pdf", "/input.docx"];
const fixture = async (name: keyof typeof reference) => new Uint8Array(await readFile(new URL(`./fixtures/docx-bidi-image/bidi-image-${name}.docx`, import.meta.url)));
// Recorded actual @matbee/libreoffice-converter 2.7.2 WASM (LibreOfficeDev 24.8.8.0.0),
// wrapper b72a3d584bc28c5111afafcf25def7a24fb5fcb0. Keep logical lam-alef despite its extraction defect.
// Sync and file cover both renderers; shared wrappers retain Latin LTR and Arabic RTL controls.
for (const route of ["command", "file", "async", "sync"] as const)
for (const name of Object.keys(reference) as (keyof typeof reference)[])
if (route === "sync" || route === "file" || name === "latin-ltr" || name === "arabic-rtl")
test(`retains bidi inline picture and semantic text: ${name} (${route})`, async () => {
  // Inputs retain the supplied document, theme and Normal/default styles; unused styles are omitted.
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
  const {images, glyphs} = pdf.getPage(0).evaluateDisplayList();
  assert.equal(images.length, reference[name].images.length);
  const expectedText = name.startsWith("latin") ? "Before  After" : name.startsWith("arabic-after") ? "Before  سلام" : "سلام  After";
  assert.equal(glyphs.map(g => g.unicode).join(""), expectedText);
  const extracted = pdf.extractPages({mode: "raw", wordBreakThreshold: Infinity, preserveSpaces: true}).flatMap(p => p.blocks.flatMap(b => b.lines.map(l => l.text))).join("");
  assert.equal(extracted.split(" ").filter(Boolean).join(" "), expectedText.split(" ").filter(Boolean).join(" "));
  assert.ok(glyphs.filter(g => g.unicode.trim()).every(g => g.outline), "text remains font glyphs");
  for (const image of images) {
    const expected = reference[name].images[0]!;
    assert.deepEqual(image.matrix.slice(0, 4), [24, 0, 0, 12]);
    assert.ok(image.decodedRgba);
    assert.equal(image.decodedRgba.length, 80 * 40 * 4);
    const rgb = image.decodedRgba.filter((_, i) => i % 4 !== 3);
    assert.equal(createHash("md5").update(rgb).digest("hex"), expected.digest);
    assert.ok(image.decodedRgba.every((value, i) => i % 4 !== 3 || value === 255));
    assert.ok(Math.abs(image.matrix[4]! - expected.bbox[0]!) < 1, "horizontal position matches WASM within fallback-space rounding");
    assert.ok(Math.abs(image.matrix[5]! - (792 - expected.bbox[3]!)) < 0.1, "baseline matches WASM");
    // Compare relative visual order; fallback-space rounding is independent of object composition.
    const latin = glyphs.find(g => g.unicode === (name.startsWith("arabic-") && !name.startsWith("arabic-after") ? "A" : "B"))!;
    const latinReference = reference[name].words.find(word => word[4] === (latin.unicode === "A" ? "After" : "Before"))!;
    assert.equal(latin.matrix[4] < image.matrix[4]!, Number(latinReference[0]) < expected.bbox[0]!);
    const arabic = glyphs.filter(g => [...g.unicode].some(c => c.codePointAt(0)! >= 0x600));
    if (arabic.length) {
      const word = reference[name].words.find(word => word[4] === "سالم")!;
      assert.ok(arabic.every(g => Number(word[0]) < expected.bbox[0]! ? g.matrix[4] + g.advanceWidth <= image.matrix[4]! : g.matrix[4] >= image.matrix[4]! + 24), "Arabic stays on the reference side of the picture");
    }
  }
  await fs.destroy();
});

test("bidi objects have their own advances and anchors without entering font shaping", () => {
  const image = {width: 24, height: 12, margins: {left: 3, right: 5}};
  const style = {start: 2, length: 3, bold: false, italic: false, image};
  const bidi = docxBidiText("AB\ufffcCD", [style], false, new AbortController().signal, "rtl")!;
  const line = bidi.line(0, 7), object = line.images[0]!;
  assert.equal(bidi.widthAt(2), 32);
  assert.equal(line.glyphs.map(g => g.unicode).join(""), "ABCD");
  assert.ok(line.glyphs.every(g => !g.actualText?.includes("\ufffc")));
  assert.equal(object.image, image, "layout keeps the existing image handle");
  assert.equal(line.anchor(5), object.x + object.advance);
  assert.equal(bidi.line(2, 5).glyphs.length, 0);
  assert.equal(bidi.line(2, 5).images.length, 1);
  assert.equal(bidi.line(5, 7).images.length, 0);
  assert.throws(() => docxBidiText("\ufffc".repeat(65537), [style], false, new AbortController().signal, "rtl"), /paragraph working limit/);
  assert.throws(() => docxBidiText("\ufffc", Array.from({length: 65537}, () => style), false, new AbortController().signal, "rtl"), /style working limit/);
  assert.throws(() => docxBidiText("AB\ufffcCD", [style], false, AbortSignal.abort(), "rtl"), {name: "AbortError"});
});

function wrappedPictures() {
  const encode = (value: string) => new TextEncoder().encode(value);
  const pixels = new Uint8Array(256 * 256 * 4);
  for (let i = 0; i < pixels.length; i++) pixels[i] = i % 4 === 3 ? 255 : (i * 31 + (i >> 8)) % 256;
  const picture = '<w:r><w:rPr><w:spacing w:val="40"/></w:rPr><w:drawing><wp:inline distL="0" distR="0"><wp:extent cx="304800" cy="609600"/><a:blip r:embed="image"/></wp:inline></w:drawing></w:r>';
  return createStoredZipArchive({
    "word/document.xml": encode(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><w:body><w:p><w:pPr><w:bidi/><w:spacing w:after="0" w:line="240" w:lineRule="auto"/></w:pPr><w:r><w:t>Before</w:t><w:br/></w:r>${picture}<w:r><w:br/><w:t>سلام After</w:t><w:br/></w:r>${picture}<w:r><w:br/><w:t>End</w:t></w:r></w:p></w:body></w:document>`),
    "word/_rels/document.xml.rels": encode('<Relationships><Relationship Id="image" Target="media/image.png"/></Relationships>'),
    "word/media/image.png": encodePng({width: 256, height: 256, data: pixels})
  });
}
for (const route of ["async", "sync"] as const) test(`keeps tall objects on their own wrapped lines (${route})`, async () => {
  const input = wrappedPictures(), files = new Map([["/input.docx", input]]);
  const result = await (route === "sync" ? runSofficeCliSync(args, files) : runSofficeCli(args, files));
  assert.equal(result.exitCode, 0, result.stderr);
  const {images, glyphs} = PdfDocument.load(files.get("/input.pdf")!).getPage(0).evaluateDisplayList();
  assert.equal(images.length, 2);
  assert.equal(glyphs.map(g => g.unicode).join(""), "Beforeسلام AfterEnd");
  const before = glyphs[0]!, middle = glyphs.find(g => g.unicode === "A")!, end = glyphs.find(g => g.unicode === "E")!;
  assert.ok(before.baselineY > images[0]!.matrix[5]! + 48);
  assert.ok(images[0]!.matrix[5]! > middle.baselineY + middle.fontSize * 0.75);
  assert.ok(middle.baselineY > images[1]!.matrix[5]! + 48);
  assert.ok(images[1]!.matrix[5]! > end.baselineY + end.fontSize * 0.75);
  assert.deepEqual(files.get("/input.docx"), input);
});

for (const failure of ["none", "output limit", "storage limit", "cancel storage", "cancel publication"] as const)
test(`bidi pictures preserve bounded storage and atomic output: ${failure}`, async () => {
  // Force backing-store IO beyond both published and current retained caches.
  const input = createStoredZipArchive({...Object.fromEntries(readZipArchiveEntries(wrappedPictures())), "padding.bin": new Uint8Array(9 * 1024 * 1024)}), fs = createMemoryFuseFileSystem(), saved = new TextEncoder().encode("previous PDF");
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
    assert.equal(PdfDocument.load(await readFuseFile(fs, "/input.pdf")).getPage(0).evaluateDisplayList().images.length, 2);
  } else await assert.rejects(run, failure === "output limit" ? /limit/i : (error: unknown) => error === stopped);
  fs.read = read;
  assert.ok(created > 0); assert.equal(closed, created);
  if (failure !== "none") assert.deepEqual(await readFuseFile(fs, "/input.pdf"), saved);
  assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
  assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.docx", "input.pdf"]);
  await fs.destroy();
});

test("buffered cancellation preserves source and previous output", async () => {
  const input = new Uint8Array(await readFile(new URL("./fixtures/docx-image-tracking/bidi-image-detail-rtl-track40.docx", import.meta.url)));
  const saved = new TextEncoder().encode("previous PDF"), files = new Map([["/input.docx", input], ["/input.pdf", saved]]);
  const controller = new AbortController(), cancelled = new Error("cancel buffered bidi picture");
  const conversion = runSofficeCli(args, files, "/", {signal: controller.signal});
  controller.abort(cancelled);
  await assert.rejects(conversion, error => error === cancelled);
  assert.deepEqual(files, new Map([["/input.docx", input], ["/input.pdf", saved]]));
});
