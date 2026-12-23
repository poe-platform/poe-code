import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {it} from "node:test";
import {PdfDocument, decodePng} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli, runSofficeCliSync, runSofficeFileCli} from "./index.js";

const encode = (text: string) => new TextEncoder().encode(text);
const decode = (bytes: Uint8Array | undefined) => new TextDecoder().decode(bytes);
const source = (kind: string, attributes = 'flipV="1"') => {
  const input = new Uint8Array(readFileSync(new URL(`./fixtures/docx-story-vertical-reflection/${kind}.docx`, import.meta.url)));
  if (attributes === 'flipV="1"') return input;
  const entries = readZipArchiveEntries(input), path = `word/audit-${kind}.xml`;
  entries.set(path, encode(decode(entries.get(path)).replace('flipV="1"', attributes)));
  return createStoredZipArchive(Object.fromEntries(entries));
};

// Recorded LibreOfficeDev 24.8.8 (Matbee 2.7.2): 80x40 source pixels,
// 48x24pt visible size, reflected vertically in both two-page stories.
// The ODT body-helper diagnostic differed by 1 header / 4 footer pixels:
// its PDF painted the picture before text; direct DOCX painted it after text.
// Moving only that diagnostic image paint after text removes every residual
// pixel on both pages, including both flips. This renderer separately retains
// its existing story coordinates; these checks do not claim full-page parity.
for (const kind of ["header", "footer"]) for (const [attributes, reflected, horizontal] of [
  ['flipV="1"', true, false], ['flipV="1" flipH="1"', true, true], ['flipV="true"', true], ['flipV=" &#49; " flipH="false"', true],
  ["", false], ['flipV="0" flipH="0" rot="0"', false], ['flipV="false"', false]
] as const) it(`reflects ${kind} pictures vertically on both PDF pages (${attributes})`, async () => {
  const input = source(kind, attributes), original = input.slice();
  const files = new Map([["/source.docx", input]]), control = new Map([["/source.docx", source(kind, "")]]);
  const args = ["--headless", "--convert-to", "pdf", "--outdir", "/output", "/source.docx"];
  const result = await runSofficeCli(args, files);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal((await runSofficeCli(args, control)).exitCode, 0);
  const pdf = PdfDocument.load(files.get("/output/source.pdf")!), plain = PdfDocument.load(control.get("/output/source.pdf")!);
  const png = [...readZipArchiveEntries(input)].find(([path]) => path.startsWith("word/media/"))![1];
  assert.equal(pdf.pageCount, 2);
  for (let page = 0; page < 2; page++) {
    const display = pdf.getPage(page).evaluateDisplayList(), unreflected = plain.getPage(page).evaluateDisplayList();
    assert.equal(display.images.length, 1);
    const image = display.images[0]!, originalImage = unreflected.images[0]!;
    assert.deepEqual([image.width, image.height], [80, 40]);
    assert.deepEqual(image.decodedRgba, decodePng(png).data);
    assert.deepEqual(image.matrix, [horizontal ? -48 : 48, 0, 0, reflected ? -24 : 24, originalImage.matrix[4] + (horizontal ? 48 : 0), originalImage.matrix[5] + (reflected ? 24 : 0)]);
    assert.deepEqual(display.glyphs.map(glyph => [glyph.unicode, glyph.matrix]), unreflected.glyphs.map(glyph => [glyph.unicode, glyph.matrix]));
    if (reflected) {
      const operations = display.operations!;
      const imageAt = operations.findIndex(operation => operation.kind === "image");
      const after = operations.findIndex(operation => operation.kind === "glyph" && operation.value.unicode === "A");
      assert.ok(imageAt > after, "vertically reflected pictures cover adjacent story text at their edges");
    }
    const text = display.glyphs.map(glyph => glyph.unicode).join("");
    for (const marker of [kind === "header" ? "Header text" : "Footer text", "After", `Page ${page + 1}`]) assert.ok(text.includes(marker), text);
  }
  assert.deepEqual(input, original);
});

for (const attributes of ['flipV="1" rot="60000"', 'flipV="yes"', 'flipV=""', `flipV="${"1".repeat(100)}"`, 'flipV="1"/><a:xfrm flipV="0"', 'flipV="1"/><a:srcRect t="-25000"/><a:xfrm']) it(`rejects unsupported PDF story effects atomically (${attributes.slice(0, 40)})`, async () => {
  const input = source("header", attributes), saved = encode("previous PDF"), original = input.slice();
  const files = new Map([["/source.docx", input], ["/source.pdf", saved]]);
  const result = await runSofficeCli(["--convert-to", "pdf", "/source.docx"], files);
  assert.equal(result.exitCode, 1); assert.ok(result.stderr.includes("Unsupported DOCX"), result.stderr);
  assert.deepEqual(files.get("/source.pdf"), saved); assert.deepEqual(input, original);
});

for (const mode of ["rtf", "sync pdf"]) it(`keeps unsupported vertical reflection explicit in ${mode}`, async () => {
  const input = source("footer"), extension = mode === "sync pdf" ? "pdf" : mode, saved = encode("previous output");
  const files = new Map([["/source.docx", input], [`/source.${extension}`, saved]]);
  const args = ["--convert-to", extension, "/source.docx"];
  const result = mode === "sync pdf" ? runSofficeCliSync(args, files) : await runSofficeCli(args, files);
  assert.equal(result.exitCode, 1); assert.ok(result.stderr.includes("Unsupported DOCX"), result.stderr);
  assert.deepEqual(files.get(`/source.${extension}`), saved);
});

for (const mode of ["file", "command", "input limit", "output limit", "storage", "cancel storage", "cancel publish", "publish"] as const) it(`keeps reflected-story PDF IO bounded and output atomic (${mode})`, async t => {
  const backing = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error(mode);
  const input = source("footer"), saved = encode("previous PDF"), scratch = new Set<unknown>();
  let opened = 0, diagnostic = "", reflectionWritten = false;
  const write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    assert.ok(bytes.length <= 16384);
    await this.prepare();
    if (decode(bytes).includes("48 0 0 -24 ")) {
      reflectionWritten = true;
      if (mode === "storage") throw failure;
      if (mode === "cancel storage") controller.abort(failure);
    }
    return write.call(this, position, bytes);
  });
  const fs = {...backing,
    async createAnonymous(...args: Parameters<NonNullable<typeof backing.createAnonymous>>) {const entry = await backing.createAnonymous!(...args); scratch.add(entry.fh); opened++; return entry;},
    async release(...args: Parameters<typeof backing.release>) {scratch.delete(args[1]); return backing.release(...args);},
    async read(...args: Parameters<typeof backing.read>) {assert.ok(args[3] <= 16384); return backing.read(...args);},
    async write(...args: Parameters<NonNullable<typeof backing.write>>) {assert.ok(args[3].length <= 16384); return backing.write!(...args);},
    async publish(...args: Parameters<NonNullable<typeof backing.publish>>) {
      if (mode === "cancel publish") controller.abort(failure);
      if (mode === "publish") throw failure;
      return backing.publish!(...args);
    }
  };
  try {
    await writeFuseFile(backing, "/source.docx", input); await writeFuseFile(backing, "/source.pdf", saved);
    const args = ["--headless", "--convert-to", "pdf", "/source.docx"];
    const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {diagnostic += decode(bytes);}}};
    const pending = mode === "command" ? createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: controller.signal, stdin: toByteSource(""), ...io}) : runSofficeFileCli(args, {
      filesystem: fs, limits: mode === "input limit" ? {maxInputBytes: 10} : mode === "output limit" ? {maxOutputBytes: 100} : {}, signal: controller.signal, ...io
    });
    if (mode === "file" || mode === "command") {
      assert.equal((await pending).exitCode, 0, diagnostic);
      const pdf = PdfDocument.load(await readFuseFile(backing, "/source.pdf"));
      assert.equal(pdf.pageCount, 2);
      for (let page = 0; page < 2; page++) assert.equal(pdf.getPage(page).evaluateDisplayList().images[0]!.matrix[3], -24);
    } else {
      if (mode === "storage") {assert.equal((await pending).exitCode, 1); assert.ok(diagnostic.includes("conversion failed: storage"), diagnostic);}
      else await assert.rejects(async () => await pending, error => mode === "input limit" || mode === "output limit" ? error instanceof RangeError : error === failure);
      assert.deepEqual(await readFuseFile(backing, "/source.pdf"), saved);
    }
    if (mode !== "input limit") {assert.ok(opened > 0); assert.ok(reflectionWritten);}
    assert.equal(scratch.size, 0);
    assert.deepEqual(await readFuseFile(backing, "/source.docx"), input);
    assert.deepEqual((await readFuseDirectory(backing, "/")).map(entry => decode(entry.name)).sort(), ["source.docx", "source.pdf"]);
  } finally {await backing.destroy();}
});
