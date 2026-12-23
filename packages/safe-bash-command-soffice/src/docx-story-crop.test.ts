import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {it} from "node:test";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {PdfDocument, encodePng} from "@poe-code/pdf-ast";
import {decodePngImage} from "@poe-code/image-ast";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeFileCli} from "./index.js";

const encode = (value: string) => new TextEncoder().encode(value);
const decode = (value: Uint8Array) => new TextDecoder().decode(value);
const sources = {
  header: new Uint8Array(readFileSync(new URL("./fixtures/docx-odt-story-crop/header-plain.docx", import.meta.url))),
  footer: new Uint8Array(readFileSync(new URL("./fixtures/docx-odt-story-crop/footer-plain.docx", import.meta.url)))
};
function fixture(kind: keyof typeof sources, crop = "", transform = "", fill = "<a:fillRect/>") {
  const entries = readZipArchiveEntries(sources[kind]), path = `word/audit-${kind}.xml`;
  entries.set(path, encode(decode(entries.get(path)!).replace("<a:stretch>", `${crop}<a:stretch>`)
    .replace("<a:xfrm>", `<a:xfrm ${transform}>`).replace("<a:fillRect/>", fill)));
  return createStoredZipArchive(Object.fromEntries(entries));
}
async function convert(input: Uint8Array, route: "command" | "file" = "command", resolution = 0) {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/doc.docx", input);
    await writeFuseFile(fs, "/doc.pdf", encode("previous output"));
    let stderr = "";
    const args = ["--headless", "--convert-to", `pdf:writer_pdf_Export:${JSON.stringify({UseLosslessCompression: true, MaxImageResolution: resolution})}`, "/doc.docx"];
    const sinks = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {stderr += decode(bytes);}}};
    const result = route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...sinks})
      : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args),
        signal: new AbortController().signal, stdin: toByteSource(""), ...sinks});
    assert.equal(result.exitCode, 0, stderr);
    assert.deepEqual(await readFuseFile(fs, "/doc.docx"), input);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => decode(entry.name)).sort(), ["doc.docx", "doc.pdf"]);
    return PdfDocument.load(await readFuseFile(fs, "/doc.pdf"));
  } finally {await fs.destroy();}
}

// Recorded LibreOfficeDev 24.8.8.0.0 WASM, @matbee/libreoffice-converter 2.7.2,
// wrapper b72a3d584bc28c5111afafcf25def7a24fb5fcb0. Original two-page inputs use
// an 80x40 red/green/blue/yellow bitmap in a 48x24pt inline frame, distL=distR=0.
// Cropping moves each color boundary to 1/3 or 2/3 without changing the frame
// or surrounding text. Both pages retain the same crop; no live reference tool.
for (const kind of ["header", "footer"] as const)
it(`clips every ${kind} picture source edge on both pages without changing text or pixels`, async () => {
  const plain = await convert(fixture(kind));
  const pixels = decodePngImage(readZipArchiveEntries(sources[kind]).get("word/media/image1.png")!).data;
  for (const [crop, boundaryX, boundaryY, matrix] of [
    ['<a:srcRect l="0" t="0" r="0" b="0"/>', 0.5, 0.5, [48, 24, 0, 0]],
    ['<a:srcRect l="25000"/>', 1 / 3, 0.5, [64, 24, -16, 0]],
    ['<a:srcRect t="25000"/>', 0.5, 1 / 3, [48, 32, 0, 0]],
    ['<a:srcRect r="25000"/>', 2 / 3, 0.5, [64, 24, 0, 0]],
    ['<a:srcRect b="25000"/>', 0.5, 2 / 3, [48, 32, 0, -8]]
  ] as const) {
    const pdf = await convert(fixture(kind, crop));
    assert.equal(pdf.pageCount, 2);
    for (let index = 0; index < 2; index++) {
      const page = pdf.getPage(index), display = page.evaluateDisplayList(), control = plain.getPage(index).evaluateDisplayList();
      assert.equal(display.images.length, 1);
      const image = display.images[0]!, base = control.images[0]!;
      assert.deepEqual(image.matrix.slice(0, 4), [matrix[0], 0, 0, matrix[1]]);
      assert.ok(Math.abs(image.matrix[4] - base.matrix[4] - matrix[2]) < 0.001);
      assert.ok(Math.abs(image.matrix[5] - base.matrix[5] - matrix[3]) < 0.001);
      assert.deepEqual(display.glyphs, control.glyphs, "crop must restore graphics state before text");
      assert.deepEqual([image.width, image.height], [80, 40]);
      assert.deepEqual(image.decodedRgba, pixels, "retain original source pixels");
      const frame = image.clipRect ?? [image.matrix[4], image.matrix[5], image.matrix[4] + image.matrix[0], image.matrix[5] + image.matrix[3]];
      const expectedFrame = [base.matrix[4], base.matrix[5], base.matrix[4] + 48, base.matrix[5] + 24];
      frame.forEach((value, axis) => assert.ok(Math.abs(value - expectedFrame[axis]!) < 0.001, "preserve frame geometry"));
      const left = frame[0]!, top = page.height - frame[3]!, x = Math.floor(left * 4), y = Math.floor(top * 4);
      const raster = page.renderToBitmap({scale: 4, hideText: true, cropRect: {x, y, width: 193, height: 97}});
      for (const row of [0.15, 0.42, 0.58, 0.85]) for (const column of [0.15, 0.42, 0.58, 0.85]) {
        const offset = ((Math.floor((top + row * 24) * 4) - y) * raster.width + Math.floor((left + column * 48) * 4) - x) * 4;
        const expected = row < boundaryY ? column < boundaryX ? [255, 0, 0] : [0, 255, 0] : column < boundaryX ? [0, 0, 255] : [255, 255, 0];
        assert.deepEqual([...raster.data.subarray(offset, offset + 3)], expected, `${kind} ${crop} page ${index + 1} at ${column},${row}`);
      }
      assert.ok(page.extractText().includes("After"));
      assert.ok(page.extractText().includes(kind === "header" ? "Header text" : "Footer text"));
    }
  }
});

it("shares story crop rendering with the retained file API", async () => {
  const input = fixture("header", '<a:srcRect l="25000"/>');
  const command = await convert(input), file = await convert(input, "file");
  assert.deepEqual(file.getPage(0).evaluateDisplayList(), command.getPage(0).evaluateDisplayList());
});

for (const kind of ["header", "footer"] as const)
it(`rejects unsupported ${kind} crop rectangles, fills and reflections atomically`, async () => {
  for (const [crop, transform, fill] of [
    ['<a:srcRect l="50000" r="50000"/>', "", "<a:fillRect/>"],
    ['<a:srcRect t="100000"/>', "", "<a:fillRect/>"],
    ['<a:srcRect l="-1"/>', "", "<a:fillRect/>"],
    ['<a:srcRect l="invalid"/>', "", "<a:fillRect/>"],
    ['<a:srcRect l="25000"/><a:srcRect/>', "", "<a:fillRect/>"],
    ['<a:srcRect l="25000"/>', "", '<a:fillRect l="1"/>'],
    ['<a:srcRect l="25000"/>', "", "<a:tile/>"],
    ['<a:srcRect l="25000"/>', 'flipH="yes"', "<a:fillRect/>"],
    ['<a:srcRect l="25000"/>', 'flipV="yes"', "<a:fillRect/>"],
    ['<a:srcRect l="25000"/>', 'flipH="1" flipV="yes"', "<a:fillRect/>"],
    ['<a:srcRect l="25000"/>', 'rot="5400000"', "<a:fillRect/>"]
  ]) {
    const input = fixture(kind, crop, transform, fill), previous = encode("existing PDF"), fs = createMemoryFuseFileSystem();
    try {
      await writeFuseFile(fs, "/doc.docx", input); await writeFuseFile(fs, "/doc.pdf", previous);
      let stderr = "";
      const result = await runSofficeFileCli(["--convert-to", "pdf", "/doc.docx"], {filesystem: fs,
        stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {stderr += decode(bytes);}}});
      assert.equal(result.exitCode, 1);
      assert.ok(stderr.includes("Unsupported DOCX"), stderr);
      assert.deepEqual(await readFuseFile(fs, "/doc.docx"), input);
      assert.deepEqual(await readFuseFile(fs, "/doc.pdf"), previous);
      assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => decode(entry.name)).sort(), ["doc.docx", "doc.pdf"]);
    } finally {await fs.destroy();}
  }
});

for (const mode of ["success", "input limit", "output limit", "cancel storage", "storage", "cancel publish", "publish"] as const)
it(`keeps cropped story storage bounded and output atomic on ${mode}`, async t => {
  const backing = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error(mode);
  const input = fixture("footer", '<a:srcRect b="25000"/>'), previous = encode("existing PDF"), scratch = new Set<unknown>();
  let reached = false, opened = 0, stderr = "";
  const write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    assert.ok(bytes.length <= 16384);
    await this.prepare();
    if (decode(bytes).includes("re\nW n")) {
      reached = true;
      if (mode === "cancel storage") controller.abort(failure);
      if (mode === "storage") throw failure;
    }
    return write.call(this, position, bytes);
  });
  const fs = {...backing,
    async createAnonymous(...args: Parameters<NonNullable<typeof backing.createAnonymous>>) {const entry = await backing.createAnonymous!(...args); scratch.add(entry.fh); opened++; return entry;},
    async release(...args: Parameters<typeof backing.release>) {scratch.delete(args[1]); return backing.release(...args);},
    async read(...args: Parameters<typeof backing.read>) {assert.ok(args[3] <= 16384); return backing.read(...args);},
    async write(...args: Parameters<NonNullable<typeof backing.write>>) {assert.ok(args[3].length <= 16384); return backing.write!(...args);},
    async publish(...args: Parameters<NonNullable<typeof backing.publish>>) {if (mode === "cancel publish") controller.abort(failure); if (mode === "publish") throw failure; return backing.publish!(...args);}
  };
  try {
    await writeFuseFile(backing, "/doc.docx", input); await writeFuseFile(backing, "/doc.pdf", previous);
    const operation = runSofficeFileCli(["--convert-to", "pdf", "/doc.docx"], {filesystem: fs, signal: controller.signal,
      limits: mode === "input limit" ? {maxInputBytes: 1} : mode === "output limit" ? {maxOutputBytes: 1} : {},
      stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {stderr += decode(bytes);}}});
    if (mode === "success" || mode === "storage") {
      assert.equal((await operation).exitCode, mode === "success" ? 0 : 1, stderr);
      if (mode !== "success") assert.ok(stderr.includes(`conversion failed: ${mode}`), stderr);
    } else await assert.rejects(operation, error => mode.startsWith("cancel") || mode === "publish" ? error === failure : error instanceof RangeError);
    if (mode !== "input limit") {assert.ok(reached, "reached the crop clipping operation"); assert.ok(opened > 0);}
    assert.equal(scratch.size, 0);
    if (mode !== "success") assert.deepEqual(await readFuseFile(backing, "/doc.pdf"), previous);
    assert.deepEqual(await readFuseFile(backing, "/doc.docx"), input);
    assert.deepEqual((await readFuseDirectory(backing, "/")).map(entry => decode(entry.name)).sort(), ["doc.docx", "doc.pdf"]);
  } finally {await backing.destroy();}
});

it("uses each occurrence's crop when reducing a shared story bitmap", async () => {
  const entries = readZipArchiveEntries(sources.header), path = "word/audit-header.xml", xml = decode(entries.get(path)!);
  const start = xml.indexOf("<w:drawing>"), end = xml.indexOf("</w:drawing>") + "</w:drawing>".length, drawing = xml.slice(start, end);
  entries.set(path, encode(xml.slice(0, start) + drawing + drawing.replace("<a:stretch>", '<a:srcRect l="50000" t="50000"/><a:stretch>') + xml.slice(end)));
  const data = new Uint8Array(160 * 80 * 4).fill(255);
  entries.set("word/media/image1.png", encodePng({width: 160, height: 80, data}));
  const pdf = await convert(createStoredZipArchive(Object.fromEntries(entries)), "command", 72);
  assert.equal(pdf.pageCount, 2);
  for (let page = 0; page < 2; page++) {
    const images = pdf.getPage(page).evaluateDisplayList().images;
    assert.deepEqual(images.map(image => [image.width, image.height]), [[48, 24], [96, 48]]);
    assert.deepEqual(images.map(image => [image.matrix[0], image.matrix[3]]), [[48, 24], [96, 48]]);
  }
});
