import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {it} from "node:test";
import {PdfDocument, decodePng} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli, runSofficeFileCli} from "./index.js";
import reference from "./fixtures/docx-story-picture-shadow/reference.json" with {type: "json"};

const encode = (text: string) => new TextEncoder().encode(text);
const decode = (bytes: Uint8Array | undefined) => new TextDecoder().decode(bytes);
function source(story: string, mode: string) {
  const input = new Uint8Array(readFileSync(new URL(`./fixtures/docx-story-picture-shadow/${story}.docx`, import.meta.url)));
  if (mode === "plain") return input;
  const entries = readZipArchiveEntries(input), path = `word/audit-${story === "alpha" ? "header" : story}.xml`;
  const direction = mode === "left" ? 10800000 : mode === "down" ? 5400000 : 0;
  const opacity = mode === "transparent" ? 0 : mode === "left" ? 75000 : mode === "zero" ? 100000 : 50000;
  entries.set(path, encode(decode(entries.get(path)).replace("</pic:spPr>",
    `<a:effectLst><a:outerShdw blurRad="0" dist="${mode === "zero" ? 0 : 76200}" dir="${direction}" algn="ctr" rotWithShape="0"><a:srgbClr val="${mode === "left" ? "D02030" : "000000"}"><a:alpha val="${opacity}"/></a:srgbClr></a:outerShdw></a:effectLst></pic:spPr>`)));
  return createStoredZipArchive(Object.fromEntries(entries));
}

for (const sample of reference.cases) it(`paints retained PDF picture shadows on both pages: ${sample.name}`, async () => {
  // Shared reduced fixtures keep the source pixels, defaults and Normal style;
  // the reference records retain each original input's hash and WASM output.
  const input = source(sample.story, sample.mode);
  const original = input.slice(), files = new Map([["/source.docx", input]]);
  const result = await runSofficeCli(["--headless", "--convert-to", 'pdf:writer_pdf_Export:{"UseLosslessCompression":true}',  "--outdir", "/output", "/source.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  const pdf = PdfDocument.load(files.get("/output/source.pdf")!);
  const pixels = decodePng([...readZipArchiveEntries(input)].find(([path]) => path.startsWith("word/media/"))![1]).data;
  assert.equal(pdf.pageCount, 2);
  for (let index = 0; index < 2; index++) {
    const page = pdf.getPage(index), display = page.evaluateDisplayList(), picture = display.images.at(-1)!;
    assert.deepEqual(picture.decodedRgba, pixels, "original image colors and alpha");
    for (const [i, value] of sample.matrix.entries()) assert.ok(Math.abs(picture.matrix[i]! - value) <= 0.051, `picture matrix ${i}: ${picture.matrix[i]} vs ${value}`);
    assert.equal(display.glyphs.map(glyph => glyph.unicode).join(""), sample.text.replace("Page 1", `Page ${index + 1}`));
    for (const [glyph, expected] of [[display.glyphs[0]!, sample.before], [display.glyphs.find(glyph => glyph.unicode === "A")!, sample.after]] as const) {
      assert.ok(Math.abs(glyph.matrix[4] - expected[0]!) <= 0.051, `text x: ${glyph.matrix[4]} vs ${expected[0]}`);
      assert.ok(Math.abs(glyph.baselineY - expected[1]!) <= 0.051, `text baseline: ${glyph.baselineY} vs ${expected[1]}`);
    }
    for (const {x, y, rgba} of sample.probes) {
      const actual = page.renderToBitmap({dpi: 72, cropRect: {x, y, width: 1, height: 1}}).data;
      for (const [channel, value] of rgba.entries()) assert.ok(Math.abs(actual[channel]! - value) <= 1,
        `pixel ${x},${y} channel ${channel}: ${actual[channel]} vs ${value}`);
    }
    if (["right", "down", "left"].includes(sample.mode)) {
      const shadow = display.images[0]!;
      assert.equal(display.images.length, 2, "retained silhouette and original picture");
      assert.ok(display.operations);
      const before = display.operations.findIndex(op => op.kind === "glyph");
      const shadowIndex = display.operations.findIndex(op => op.kind === "image" && op.value === shadow);
      const pictureIndex = display.operations.findIndex(op => op.kind === "image" && op.value === picture);
      const after = display.operations.findIndex(op => op.kind === "glyph" && op.value.unicode === "A");
      assert.ok(before < shadowIndex && shadowIndex < pictureIndex && pictureIndex < after, "preceding text, shadow, picture, following text");
    } else assert.equal(display.images.length, 1, "zero/transparent controls add no visible shadow paint");
  }
  assert.deepEqual(input, original);
});

for (const mode of ["command", "storage", "cancel storage", "publish", "output limit"] as const)
it(`keeps shadow PDF IO bounded and publication atomic (${mode})`, async t => {
  const backing = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error(mode);
  const input = source("alpha", "right"), saved = encode("previous PDF"), scratch = new Set<unknown>();
  let diagnostic = "", shadowWritten = false;
  const write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    assert.ok(bytes.length <= 16384);
    await this.prepare();
    // The source has only binary alpha; half-opacity mask bytes identify the
    // new shadow storage path before publication starts.
    if (bytes.length === 3200 && bytes.includes(128) && bytes.every(byte => byte === 0 || byte === 128)) {
      shadowWritten = true;
      if (mode === "storage") throw failure;
      if (mode === "cancel storage") controller.abort(failure);
    }
    return write.call(this, position, bytes);
  });
  const fs = {...backing,
    async createAnonymous(...args: Parameters<NonNullable<typeof backing.createAnonymous>>) {const entry = await backing.createAnonymous!(...args); scratch.add(entry.fh); return entry;},
    async release(...args: Parameters<typeof backing.release>) {scratch.delete(args[1]); return backing.release(...args);},
    async read(...args: Parameters<typeof backing.read>) {assert.ok(args[3] <= 16384); return backing.read(...args);},
    async write(...args: Parameters<NonNullable<typeof backing.write>>) {assert.ok(args[3].length <= 16384); return backing.write!(...args);},
    async publish(...args: Parameters<NonNullable<typeof backing.publish>>) {if (mode === "publish") throw failure; return backing.publish!(...args);}
  };
  try {
    await writeFuseFile(backing, "/source.docx", input); await writeFuseFile(backing, "/source.pdf", saved);
    const args = ["--headless", "--convert-to", "pdf", "/source.docx"];
    const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {diagnostic += decode(bytes);}}};
    const pending = mode === "command" ? createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: controller.signal, stdin: toByteSource(""), ...io})
      : runSofficeFileCli(args, {filesystem: fs, limits: mode === "output limit" ? {maxOutputBytes: 100} : {}, signal: controller.signal, ...io});
    if (mode === "command") {
      assert.equal((await pending).exitCode, 0, diagnostic);
      const pdf = PdfDocument.load(await readFuseFile(backing, "/source.pdf"));
      assert.equal(pdf.pageCount, 2); assert.equal(pdf.getPage(1).evaluateDisplayList().images.length, 2);
    } else {
      if (mode === "storage") {assert.equal((await pending).exitCode, 1); assert.ok(diagnostic.includes("conversion failed: storage"), diagnostic);}
      else await assert.rejects(async () => await pending, error => mode === "output limit" ? error instanceof RangeError : error === failure);
      assert.deepEqual(await readFuseFile(backing, "/source.pdf"), saved);
    }
    assert.ok(shadowWritten); assert.equal(scratch.size, 0);
    assert.deepEqual(await readFuseFile(backing, "/source.docx"), input);
    assert.deepEqual((await readFuseDirectory(backing, "/")).map(entry => decode(entry.name)).sort(), ["source.docx", "source.pdf"]);
  } finally {await backing.destroy();}
});
