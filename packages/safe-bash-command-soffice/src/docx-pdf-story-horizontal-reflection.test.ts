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
function source(kind: string, attributes = 'flipH="1"') {
  const input = new Uint8Array(readFileSync(new URL(`./fixtures/docx-story-horizontal-reflection/${kind}.docx`, import.meta.url)));
  if (attributes === 'flipH="1"') return input;
  const entries = readZipArchiveEntries(input), path = `word/audit-${kind}.xml`;
  entries.set(path, encode(decode(entries.get(path)).replace('flipH="1"', attributes)));
  return createStoredZipArchive(Object.fromEntries(entries));
}

for (const kind of ["header", "footer"]) for (const [attributes, reflected] of [
  ['flipH="1"', true], ['flipH="true"', true], ['flipH=" &#49; " flipV="false"', true],
  ["", false], ['flipH="0" flipV="0" rot="0"', false], ['flipH="false"', false]
] as const) it(`paints ${kind} horizontal reflection on both PDF pages (${attributes})`, async () => {
  const input = source(kind, attributes), original = input.slice(), files = new Map([["/source.docx", input]]);
  const control = new Map([["/source.docx", source(kind, "")]]);
  const args = ["--headless", "--convert-to", "pdf", "--outdir", "/output", "/source.docx"];
  const result = await runSofficeCli(args, files);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal((await runSofficeCli(args, control)).exitCode, 0);
  const pdf = PdfDocument.load(files.get("/output/source.pdf")!), plain = PdfDocument.load(control.get("/output/source.pdf")!);
  const pixels = decodePng([...readZipArchiveEntries(input)].find(([path]) => path.startsWith("word/media/"))![1]).data;
  assert.equal(pdf.pageCount, 2);
  for (let index = 0; index < pdf.pageCount; index++) {
    const page = pdf.getPage(index), display = page.evaluateDisplayList(), baseline = plain.getPage(index).evaluateDisplayList();
    assert.equal(display.images.length, 1);
    const image = display.images[0]!, reference = baseline.images[0]!;
    assert.deepEqual(image.matrix, [reflected ? -48 : 48, 0, 0, 24, reference.matrix[4] + (reflected ? 48 : 0), reference.matrix[5]]);
    // Recorded LibreOfficeDev 24.8.8.0.0 WASM: 48x24pt at these
    // bottom-left origins on both pages. Retained story placement differs
    // by at most one twip; reflection must keep the same visible bounds.
    const recordedOrigin = kind === "header" ? [152.05, 732.05] : [147.35, 38.6];
    assert.ok(Math.abs(Math.min(image.matrix[4], image.matrix[4] + image.matrix[0]) - recordedOrigin[0]!) <= 0.051);
    assert.ok(Math.abs(image.matrix[5] - recordedOrigin[1]!) <= 0.051);
    assert.deepEqual(image.decodedRgba, pixels, "reflection preserves original decoded pixels");
    assert.deepEqual(display.glyphs, baseline.glyphs, "reflection leaves surrounding text and page flow unchanged");
    if (attributes === 'flipH="1"') {
      const raster = decodePng(page.renderToPng({scale: 1}));
      const top = page.height - image.matrix[5] - 24, left = image.matrix[4] - 48;
      for (const [x, y, pixelX, pixelY] of [[12, 6, 60, 10], [36, 6, 20, 10], [12, 18, 60, 30], [36, 18, 20, 30]]) {
        const offset = (Math.floor(top + y!) * raster.width + Math.floor(left + x!)) * 4;
        const originalOffset = (pixelY! * 80 + pixelX!) * 4;
        assert.deepEqual(raster.data.slice(offset, offset + 4), pixels.slice(originalOffset, originalOffset + 4));
      }
    }
  }
  assert.deepEqual(input, original);
});

for (const kind of ["header", "footer"]) it(`composes ${kind} horizontal reflection with source cropping`, async () => {
  const entries = readZipArchiveEntries(source(kind)), path = `word/audit-${kind}.xml`;
  entries.set(path, encode(decode(entries.get(path)).replace("<a:stretch>", '<a:srcRect l="50000"/><a:stretch>')));
  const input = createStoredZipArchive(Object.fromEntries(entries)), files = new Map([["/source.docx", input]]);
  const result = await runSofficeCli(["--convert-to", "pdf", "/source.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  const pdf = PdfDocument.load(files.get("/source.pdf")!);
  assert.equal(pdf.pageCount, 2);
  for (let index = 0; index < 2; index++) {
    const page = pdf.getPage(index), image = page.evaluateDisplayList().images[0]!, clip = image.clipRect!;
    assert.equal(image.matrix[0], -96);
    assert.ok(Math.abs(clip[2] - clip[0] - 48) < 0.001);
    assert.ok(Math.abs(clip[3] - clip[1] - 24) < 0.001);
    const raster = decodePng(page.renderToPng({scale: 1}));
    // Writer's horizontal-only reflection swaps the source crop edges:
    // the original left half remains visible, red above blue.
    for (const x of [12, 36]) for (const [y, color] of [[6, [255, 0, 0, 255]], [18, [0, 0, 255, 255]]] as const) {
      const offset = (Math.floor(page.height - clip[3] + y) * raster.width + Math.floor(clip[0] + x)) * 4;
      assert.deepEqual([...raster.data.slice(offset, offset + 4)], color);
    }
  }
});

for (const attributes of ['flipH="1" rot="60000"', 'flipH="yes"', 'flipH=""', `flipH="${"1".repeat(100)}"`, 'flipH="1"/><a:xfrm flipH="0"', 'flipH="1"/><a:srcRect l="25000"/><a:xfrm'])
it(`rejects unsupported PDF story transforms atomically (${attributes.slice(0, 40)})`, async () => {
  const input = source("header", attributes), saved = encode("previous PDF"), original = input.slice();
  const files = new Map([["/source.docx", input], ["/source.pdf", saved]]);
  const result = await runSofficeCli(["--convert-to", "pdf", "/source.docx"], files);
  assert.equal(result.exitCode, 1); assert.ok(result.stderr.includes("Unsupported DOCX"), result.stderr);
  assert.deepEqual(files.get("/source.pdf"), saved); assert.deepEqual(input, original);
});

it("keeps synchronous story reflection explicitly unsupported", () => {
  const saved = encode("previous PDF"), files = new Map([["/source.docx", source("header")], ["/source.pdf", saved]]);
  const result = runSofficeCliSync(["--convert-to", "pdf", "/source.docx"], files);
  assert.equal(result.exitCode, 1); assert.ok(result.stderr.includes("Unsupported DOCX"), result.stderr);
  assert.deepEqual(files.get("/source.pdf"), saved);
});

for (const mode of ["command", "input limit", "output limit", "storage", "cancel storage", "cancel publish", "publish"] as const)
it(`keeps reflected-story PDF IO bounded and publication atomic (${mode})`, async t => {
  const backing = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error(mode);
  const input = source("footer"), saved = encode("previous PDF"), scratch = new Set<unknown>();
  let opened = 0, diagnostic = "", reflectionWritten = false;
  const write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    assert.ok(bytes.length <= 16384);
    await this.prepare();
    if (decode(bytes).includes("-48 0 0 24")) {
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
    if (mode === "command") {
      assert.equal((await pending).exitCode, 0, diagnostic);
      const pdf = PdfDocument.load(await readFuseFile(backing, "/source.pdf"));
      assert.equal(pdf.pageCount, 2);
      assert.equal(pdf.getPage(1).evaluateDisplayList().images[0]!.matrix[0], -48);
    } else {
      if (mode === "storage") {assert.equal((await pending).exitCode, 1); assert.ok(diagnostic.includes("conversion failed: storage"), diagnostic);}
      else await assert.rejects(async () => await pending, error => mode === "cancel publish" || mode === "cancel storage" || mode === "publish" ? error === failure : error instanceof RangeError);
      assert.deepEqual(await readFuseFile(backing, "/source.pdf"), saved);
    }
    if (mode !== "input limit") {assert.ok(opened > 0); assert.ok(reflectionWritten);}
    assert.equal(scratch.size, 0);
    assert.deepEqual(await readFuseFile(backing, "/source.docx"), input);
    assert.deepEqual((await readFuseDirectory(backing, "/")).map(entry => decode(entry.name)).sort(), ["source.docx", "source.pdf"]);
  } finally {await backing.destroy();}
});
