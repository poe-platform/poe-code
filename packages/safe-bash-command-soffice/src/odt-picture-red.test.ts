import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {readFileSync} from "node:fs";
import {it} from "node:test";
import {decodePngToStorage} from "@poe-code/image-ast";
import {PdfDocument, dictGet, encodePng, type PdfDisplayList} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli, runSofficeCliSync} from "./index.js";
import {applyPictureTone, odtPictureTone, retainOdtPictureTone} from "./odt-picture-tone.js";
import references from "./fixtures/odt-picture-red/wasm.json" with {type: "json"};

// Original ODTs and decoded RGB hashes recorded with
// @matbee/libreoffice-converter 2.7.2 (LibreOffice WASM 24.8.8).
// Each hash covers all 864 channels, including both clipped red extremes.
for (const kind of ["png", "jpeg"]) it(`matches recorded ODT ${kind} red pixels and preserves geometry`, async t => {
  let baseline: PdfDisplayList | undefined;
  for (const sample of references.filter(item => item.kind === kind)) await t.test(sample.name, async () => {
    const input = new Uint8Array(readFileSync(new URL(`./fixtures/odt-picture-red/${sample.name}.odt`, import.meta.url)));
    assert.equal(createHash("sha256").update(input).digest("hex"), sample.sha256);
    const original = input.slice(), fs = createMemoryFuseFileSystem();
    try {
      await writeFuseFile(fs, "/doc.odt", input);
      const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
        ...createCommandArguments(["--headless", "--convert-to", 'pdf:writer_pdf_Export:{"UseLosslessCompression":true}', "/doc.odt"]),
        signal: new AbortController().signal, stdin: toByteSource(""), stdout: {async write() {}},
        stderr: {async write(bytes) {assert.fail(new TextDecoder().decode(bytes));}}});
      assert.equal(result.exitCode, 0, sample.name);
      assert.deepEqual(await readFuseFile(fs, "/doc.odt"), original);
      const pdf = PdfDocument.load(await readFuseFile(fs, "/doc.pdf"));
      assert.equal(pdf.pageCount, 1);
      const display = pdf.getPage(0).evaluateDisplayList();
      assert.equal(display.images.length, 1);
      const image = display.images[0]!;
      if (sample.name.endsWith("baseline")) baseline = display;
      else {
        assert.deepEqual(image.matrix, baseline!.images[0]!.matrix);
        assert.deepEqual(display.glyphs, baseline!.glyphs);
      }
      assert.deepEqual([image.width, image.height], sample.size);
      if (sample.name === "jpeg-baseline") {
        // Baseline JPEG remains encoded; the PDF decoder uses different IDCT rounding.
        const media = [...readZipArchiveEntries(input)].find(([name]) => name.startsWith("Pictures/"))![1];
        const stream = [...pdf.cos.objects.values()].map(object => object.value).find(value => {
          if (value.kind !== "stream") return false;
          const filter = dictGet(value.dict, "Filter");
          return filter?.kind === "name" && filter.decoded === "DCTDecode";
        });
        assert.ok(stream?.kind === "stream");
        assert.deepEqual(stream.rawBytes, media);
      } else {
        assert.ok(image.decodedRgba);
        const rgb = image.decodedRgba.filter((_, index) => index % 4 !== 3);
        assert.equal(createHash("sha256").update(rgb).digest("hex"), sample.rgbSHA256, sample.name);
        assert.ok(image.decodedRgba.every((value, index) => index % 4 !== 3 || value === 255));
      }
    } finally {await fs.destroy();}
  });
});

it("applies red adjustment through the synchronous SDK", () => {
  const reference = references.find(item => item.name === "png-red-plus25")!;
  const input = new Uint8Array(readFileSync(new URL(`./fixtures/odt-picture-red/${reference.name}.odt`, import.meta.url)));
  const original = input.slice(), files = new Map([["/doc.odt", input]]);
  const result = runSofficeCliSync(["--convert-to", 'pdf:writer_pdf_Export:{"UseLosslessCompression":true}', "/doc.odt"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(files.get("/doc.odt"), original);
  const image = PdfDocument.load(files.get("/doc.pdf")!).getPage(0).evaluateDisplayList().images[0]!;
  const rgb = image.decodedRgba!.filter((_, index) => index % 4 !== 3);
  assert.equal(createHash("sha256").update(rgb).digest("hex"), reference.rgbSHA256);
});

it("combines channel offsets and contrast before clipping, preserving alpha", () => {
  const pixels = Uint8Array.of(1, 128, 240, 90);
  applyPictureTone(pixels, odtPictureTone(undefined, "25%", "-25%", "25%")!);
  // Clipping contrast first would turn the red sample into 64 instead of 23.
  assert.deepEqual(pixels, Uint8Array.of(23, 64, 255, 90));
});

for (const cell of [false, true]) it(`retains signed red adjustment for a standalone picture (cell=${cell})`, async () => {
  const frame = '<draw:frame draw:style-name="Picture" text:anchor-type="as-char" svg:width="24pt" svg:height="12pt"><draw:image xlink:href="image.png"/></draw:frame>';
  const paragraph = `<text:p>${frame}</text:p>`;
  const input = createStoredZipArchive({
    "content.xml": new TextEncoder().encode(`<office xmlns:style="style" xmlns:draw="draw" xmlns:text="text" xmlns:svg="svg" xmlns:xlink="xlink" xmlns:table="table"><style:style style:name="Picture" style:family="graphic"><style:graphic-properties draw:red="+25%"/></style:style>${cell ? `<table:table><table:table-row><table:table-cell>${paragraph}</table:table-cell></table:table-row></table:table>` : paragraph}</office>`),
    "image.png": encodePng({width: 1, height: 1, data: Uint8Array.of(225, 35, 45, 128)})
  });
  const original = input.slice(), files = new Map([["/doc.odt", input]]);
  const result = await runSofficeCli(["--convert-to", 'pdf:writer_pdf_Export:{"UseLosslessCompression":true}', "/doc.odt"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  const image = PdfDocument.load(files.get("/doc.pdf")!).getPage(0).evaluateDisplayList().images[0]!;
  assert.deepEqual(image.decodedRgba, Uint8Array.of(255, 35, 45, 128));
  assert.deepEqual(files.get("/doc.odt"), original);
});

for (const red of [-100, 100]) it(`bounds red-adjustment IO and preserves alpha and source bytes (${red}%)`, async () => {
  const fs = createMemoryFuseFileSystem(), signal = new AbortController().signal;
  const storage = new PagedStorage({fs, cwd: "/", env: {}, signal});
  const png = encodePng({width: 80, height: 80, data: Uint8Array.from({length: 80 * 80 * 4}, (_, i) => [225, 35, 45, 128][i % 4]!)});
  const position = await storage.append(png);
  const backing = new Proxy(storage, {get(target, key) {
    if (key === "read") return (offset: number, length: number) => {assert.ok(length <= 16384); return target.read(offset, length);};
    if (key === "write") return (offset: number, bytes: Uint8Array) => {assert.ok(bytes.length <= 16384); return target.write(offset, bytes);};
    if (key === "append") return (bytes: Uint8Array) => {assert.ok(bytes.length <= 16384); return target.append(bytes);};
    const value = Reflect.get(target, key, target);
    return typeof value === "function" ? value.bind(target) : value;
  }});
  try {
    const image = await retainOdtPictureTone(backing, {position, size: png.length}, odtPictureTone(undefined, undefined, undefined, `${red}%`)!, signal);
    const decoded = await decodePngToStorage({size: image.size, read: (offset, length) => storage.read(image.position + offset, length)}, storage, signal);
    const expected = Uint8Array.from({length: 80 * 80 * 4}, (_, i) => [red > 0 ? 255 : 0, 35, 45, 128][i % 4]!);
    for (let offset = 0; offset < expected.length; offset += 16384) {
      const end = Math.min(offset + 16384, expected.length);
      assert.deepEqual(await storage.read(decoded.position + offset, end - offset), expected.subarray(offset, end));
    }
    assert.deepEqual(await storage.read(position, png.length), png);
  } finally {await storage.close(); await fs.destroy();}
});
