import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { PagedStorage } from "@poe-code/safe-fs/storage";
import { RetainedRtfText } from "./retained-rtf.js";
import { retainTextPdf } from "./retained-pdf.js";
import { retainCellLines } from "./retained-cell-lines.js";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, runSofficeCli, runSofficeFileCli } from "./index.js";

// Original RTF PNG and decoded RGB hash recorded with LibreOffice WASM 2.7.2.
const png = "89504e470d0a1a0a0000000d4948445200000020000000200802000000fc18eda30000002d49444154789cedcdb10d000008c330e0ff9fe1864a8ccedebab7b2bab2c584ff71000000000000000000e0ab03917a023f55320bb40000000049454e44ae426082";
const picture = String.raw`{\pict\pngblip\picw32\pich32\picwgoal480\pichgoal480 ${png}}`;
const inputFor = (body: string, width = 8640) => new TextEncoder().encode(String.raw`{\rtf1\ansi\deff0{\fonttbl{\f0 Times New Roman;}}\f0\fs24 \trowd\cellx${width}\intbl ${body}\cell\row}`);
const args = ["--headless", "--convert-to", "pdf", "/input.rtf"];
const samples = [
  {name: "plain", body: "Before After", text: "Before After", images: 0},
  {name: "inline", body: `Before ${picture} After`, text: "Before  After", images: 1},
  {name: "leading", body: `${picture} After`, text: " After", images: 1},
  {name: "trailing", body: `Before ${picture}`, text: "Before ", images: 1},
  {name: "only", body: picture, text: "", images: 1},
  {name: "adjacent", body: `Before ${picture}${picture} After`, text: "Before  After", images: 2}
];

async function convert(input: Uint8Array, route: "file" | "async" | "command" = "file") {
  const fs = createMemoryFuseFileSystem(), saved = new TextEncoder().encode("existing PDF");
  const original = input.slice(), files = new Map([["/input.rtf", input], ["/input.pdf", saved]]);
  await writeFuseFile(fs, "/input.rtf", input); await writeFuseFile(fs, "/input.pdf", saved);
  let stderr = "";
  const sinks = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {stderr += new TextDecoder().decode(bytes);}}};
  const result = route === "async" ? await runSofficeCli(args, files)
    : route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...sinks})
    : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), ...sinks});
  assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
  assert.deepEqual(await readFuseFile(fs, "/input.rtf"), original);
  assert.deepEqual(files.get("/input.rtf"), original);
  assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.pdf", "input.rtf"]);
  const output = route === "async" ? files.get("/input.pdf")! : await readFuseFile(fs, "/input.pdf");
  assert.notDeepEqual(output, saved);
  return PdfDocument.load(output);
}

for (const route of ["file", "async"] as const) for (const sample of samples) {
  it(`renders ${sample.name} RTF cell PNG at its authored position (${route})`, async () => {
    const pdf = await convert(inputFor(sample.body), route), display = pdf.getPage(0).evaluateDisplayList();
    assert.equal(pdf.pageCount, 1);
    assert.equal(display.glyphs.map(glyph => glyph.unicode).join(""), sample.text);
    assert.equal(display.images.length, sample.images);
    for (const [index, image] of display.images.entries()) {
      assert.equal(image.width, 32); assert.equal(image.height, 32);
      assert.equal(image.matrix[0], 24); assert.equal(image.matrix[3], 24);
      assert.equal(createHash("sha256").update(image.decodedRgba!.filter((_, offset) => offset % 4 !== 3)).digest("hex"), "c62df8d85984bd8c951e258ac4fb11685ce4ea141fe9d78cb1801d9cb0e137b7");
      assert.ok(Math.abs(image.matrix[4] - (sample.body.startsWith("Before") ? 107.652 : 72) - index * 24) < 0.1);
      for (const glyph of display.glyphs) assert.ok(Math.abs(glyph.baselineY - image.matrix[5]) < 0.1);
      if (sample.body.startsWith("Before")) assert.ok(display.glyphs[5]!.bbox[2] <= image.matrix[4]);
      if (sample.body.endsWith("After")) assert.ok(display.glyphs.at(-5)!.bbox[0] >= image.matrix[4] + 24);
    }
  });
}

it("renders cell PNGs through the command adapter", async () => {
  const pdf = await convert(inputFor(`Before ${picture} After`), "command");
  assert.equal(pdf.getPage(0).evaluateDisplayList().images.length, 1);
});

it("wraps cell images and reserves their height before following text and rows", async () => {
  const tall = picture.replace("pichgoal480", "pichgoal1600");
  const source = new TextDecoder().decode(inputFor(`Before ${tall} After`, 900));
  const input = new TextEncoder().encode(source.slice(0, -1) + String.raw`\trowd\cellx900\intbl Below\cell\row}`);
  const pdf = await convert(input), display = pdf.getPage(0).evaluateDisplayList(), image = display.images[0]!;
  assert.equal(display.glyphs.map(glyph => glyph.unicode).join(""), "Before  AfterBelow");
  assert.equal(image.matrix[3], 80);
  assert.equal(image.matrix[4], 72);
  assert.ok(display.glyphs[0]!.baselineY > image.matrix[5] + image.matrix[3]);
  assert.ok(display.glyphs[8]!.baselineY + 12 < image.matrix[5]);
  assert.ok(display.glyphs.at(-1)!.baselineY < display.glyphs[8]!.baselineY - 12);
});

for (const mode of ["budget", "cancel parsing", "cancel publication", "write", "invalid", "placeholder"] as const) {
  it(`preserves source/output sentinels and releases cell-image storage on ${mode}`, async () => {
    const fs = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error(mode);
    const body = mode === "placeholder" ? String.raw`\u-4?` : picture;
    const input = inputFor(`Before ${mode === "invalid" ? body.replace("89504e47", "00504e47") : body} After`);
    const saved = new TextEncoder().encode("saved PDF"), scratch = new Set<unknown>();
    await writeFuseFile(fs, "/input.rtf", input); await writeFuseFile(fs, "/input.pdf", saved);
    const filesystem = new Proxy(fs, {get(target, key) {
      if (key === "createAnonymous") return async (...values: Parameters<NonNullable<typeof target.createAnonymous>>) => {
        const entry = await target.createAnonymous!(...values); scratch.add(entry.fh); return entry;
      };
      if (key === "release") return async (...values: Parameters<typeof target.release>) => {
        scratch.delete(values[1]); return target.release(...values);
      };
      if (key === "publish") return async (parent: Parameters<NonNullable<typeof target.publish>>[0], name: Uint8Array, chunks: AsyncIterable<Uint8Array>, options: Parameters<NonNullable<typeof target.publish>>[3]) => {
        return target.publish!(parent, name, (async function* () {
          for await (const bytes of chunks) {
            if (mode === "write") throw failure;
            if (mode === "cancel publication") controller.abort(failure);
            yield bytes;
          }
        })(), options);
      };
      const value = Reflect.get(target, key, target); return typeof value === "function" ? value.bind(target) : value;
    }});
    let stderr = "";
    const conversion = runSofficeFileCli(args, {filesystem, signal: controller.signal,
      limits: mode === "budget" ? {maxOutputBytes: 400} : {},
      inputBudget: {check() {if (mode === "cancel parsing") setTimeout(() => controller.abort(failure), 0);}},
      stdout: {async write() {}}, stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}
    });
    if (mode === "invalid" || mode === "placeholder") {
      assert.equal((await conversion).exitCode, 1);
      assert.ok(stderr.includes(mode === "invalid" ? "Invalid RTF PNG signature" : "U+FFFC"), stderr);
    } else await assert.rejects(conversion, error => mode === "budget" ? error instanceof RangeError : error === failure);
    assert.equal(scratch.size, 0);
    assert.deepEqual(await readFuseFile(fs, "/input.rtf"), input);
    assert.deepEqual(await readFuseFile(fs, "/input.pdf"), saved);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.pdf", "input.rtf"]);
  });
}

for (const offset of [4094, 4095]) it(`paints a split cell-image marker at byte ${offset} with one cached storage page`, async () => {
  const fs = createMemoryFuseFileSystem(), signal = new AbortController().signal;
  const context = {fs, cwd: "/", env: {}, signal}, storage = new PagedStorage(context, 1);
  const rtf = new RetainedRtfText(storage, signal), prefix = "a".repeat(offset);
  const input = inputFor(String.raw`\fs2 ${prefix}${picture} After`);
  try {
    const snapshots = [];
    for (let index = 0; index < 2; index++) snapshots.push(await rtf.retain(await storage.append(input), input.length, true));
    for (const snapshot of snapshots) {
      const output = await retainTextPdf(storage, rtf, snapshot, undefined, context), chunks = [];
      for await (const bytes of output.read()) chunks.push(bytes);
      const pdf = PdfDocument.load(Buffer.concat(chunks)), display = pdf.getPage(0).evaluateDisplayList();
      assert.equal(pdf.pageCount, 1);
      assert.equal(display.glyphs.map(glyph => glyph.unicode).join(""), prefix + " After");
      assert.equal(display.images.length, 1);
      assert.equal(display.images[0]!.matrix[0], 24);
    }
  } finally { await storage.close(); }
  assert.deepEqual(await readFuseDirectory(fs, "/"), []);
});

it("retains the font descent below a picture-only cell line", async () => {
  const fs = createMemoryFuseFileSystem(), signal = new AbortController().signal;
  const storage = new PagedStorage({fs, cwd: "/", env: {}, signal}, 1);
  try {
    const lines = await retainCellLines(storage, (async function* () {yield new TextEncoder().encode("\ufffc\nH");})(),
      (async function* () {
        yield {start: 0, length: 3, size: 12, bold: false, italic: false, fontFamily: "Times-Roman" as const, image: {position: 0, size: 1, width: 24, height: 24}};
        yield {start: 3, length: 2, size: 12, bold: false, italic: false, fontFamily: "Times-Roman" as const};
      })(), 100, signal, "writer");
    assert.equal(lines.count, 1);
    assert.equal(await lines.baselines.get(0n), 24000n);
    assert.equal(await lines.baselines.get(1n), 37800n);
    assert.ok(Math.abs(lines.height - 40.4) < 0.002);
  } finally { await storage.close(); }
  assert.deepEqual(await readFuseDirectory(fs, "/"), []);
});
