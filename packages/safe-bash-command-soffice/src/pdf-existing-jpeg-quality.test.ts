import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { PagedStorage } from "@poe-code/safe-fs/storage";
import { PdfDocument, dictGet } from "@poe-code/pdf-ast";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeFileCli } from "./index.js";
import { retainPdfImage } from "./retained-pdf-image.js";

const jpeg = new Uint8Array(readFileSync(new URL("./fixtures/pdf-existing-jpeg-quality.jpg", import.meta.url)));
const encode = (text: string) => new TextEncoder().encode(text);
const input = createStoredZipArchive({
  "word/document.xml": encode('<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><w:body><w:p><w:r><w:t>Before image</w:t></w:r></w:p><w:p><w:drawing><wp:extent cx="1828800" cy="914400"/><a:blip r:embed="pic"/></w:drawing></w:p><w:p><w:r><w:t>After image</w:t></w:r></w:p></w:body></w:document>'),
  "word/_rels/document.xml.rels": encode('<Relationship Id="pic" Target="media/pic.jpg"/>'),
  "word/media/pic.jpg": jpeg
});

it("honors explicit lossy JPEG quality while preserving lossless bytes, placement and text", async t => {
  // Recorded LibreOffice WASM 24.8.8: Quality90 and Quality10 produce distinct
  // JPEGs; lossless preserves this source, and 150 DPI reduces it to 300x150.
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/input.docx", input);
  async function convert(quality?: number, lossless = true, reduce = false) {
    const filter = quality === undefined ? 'pdf:writer_pdf_Export:{"UseLosslessCompression":true}' : `pdf:writer_pdf_Export:${JSON.stringify({
      UseLosslessCompression: {type: "boolean", value: String(lossless)},
      Quality: {type: "long", value: String(quality)},
      ReduceImageResolution: {type: "boolean", value: String(reduce)},
      MaxImageResolution: {type: "long", value: "150"}
    })}`;
    const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(["--headless", "--convert-to", filter, "/input.docx"]),
      signal: new AbortController().signal, stdin: toByteSource(""), stdout: {async write() {}},
      stderr: {async write(bytes) {assert.fail(new TextDecoder().decode(bytes));}}
    });
    assert.equal(result.exitCode, 0);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
    const pdf = PdfDocument.load(await readFuseFile(fs, "/input.pdf"));
    assert.equal(pdf.pageCount, 1);
    assert.ok(pdf.extractText().includes("Before image"));
    assert.ok(pdf.extractText().includes("After image"));
    const display = pdf.getPage(0).evaluateDisplayList();
    assert.equal(display.images.length, 1);
    const image = display.images[0]!;
    assert.deepEqual([image.width, image.height], reduce ? [300, 150] : [600, 300]);
    assert.deepEqual([Math.abs(image.matrix[0]), Math.abs(image.matrix[3])], [144, 72]);
    assert.ok(image.decodedRgba);
    const stream = [...pdf.cos.objects.values()].map(object => object.value).find(value => {
      if (value.kind !== "stream") return false;
      const subtype = dictGet(value.dict, "Subtype");
      return subtype?.kind === "name" && subtype.decoded === "Image";
    });
    assert.ok(stream?.kind === "stream");
    const compression = dictGet(stream.dict, "Filter");
    assert.equal(compression?.kind === "name" ? compression.decoded : undefined, lossless && reduce ? "FlateDecode" : "DCTDecode");
    if (lossless && !reduce) assert.deepEqual(stream.rawBytes, jpeg);
    return {bytes: stream.rawBytes, image, glyphs: display.glyphs};
  }
  try {
    const original = await convert();
    const high = await convert(90, false), low = await convert(10, false);
    assert.ok(low.bytes.length < high.bytes.length, `Quality10 ${low.bytes.length} must be smaller than Quality90 ${high.bytes.length}`);
    const quantization = (bytes: Uint8Array) => {
      const tables = [];
      for (let offset = 2; offset < bytes.length;) {
        assert.equal(bytes[offset++], 255);
        const marker = bytes[offset++]!;
        if (marker === 218) break;
        const length = bytes[offset]! * 256 + bytes[offset + 1]!;
        assert.ok(length >= 2 && offset + length <= bytes.length);
        if (marker === 219) tables.push(bytes.slice(offset + 2, offset + length));
        offset += length;
      }
      assert.ok(tables.length > 0, "JPEG contains quantization tables");
      return tables;
    };
    assert.notDeepEqual(quantization(high.bytes), quantization(low.bytes));
    const error = (rgba: Uint8Array) => {
      let sum = 0;
      for (let i = 0; i < rgba.length; i++) if (i % 4 !== 3) sum += Math.abs(rgba[i]! - original.image.decodedRgba![i]!);
      return sum / (600 * 300 * 3);
    };
    const highError = error(high.image.decodedRgba!), lowError = error(low.image.decodedRgba!);
    t.diagnostic(`Quality90: ${high.bytes.length} bytes, MAE ${highError}; Quality10: ${low.bytes.length} bytes, MAE ${lowError}`);
    assert.ok(highError > 0 && highError < 10, `Quality90 retains source colors (MAE ${highError})`);
    assert.ok(lowError > highError * 1.5, `Quality10 MAE ${lowError} must exceed Quality90 ${highError}`);
    for (const result of [high, low, await convert(10), await convert(90), await convert(90, true, true), await convert(10, false, true)]) {
      assert.deepEqual(result.image.matrix, original.image.matrix);
      assert.deepEqual(result.glyphs, original.glyphs);
    }
  } finally {await fs.destroy();}
});

for (const mode of ["limit", "cancel"] as const) it(`keeps source JPEG document and previous output on ${mode}`, async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController();
  const previous = encode("previous PDF"), failure = new Error("cancel JPEG conversion");
  await writeFuseFile(fs, "/input.docx", input);
  await writeFuseFile(fs, "/input.pdf", previous);
  try {
    await assert.rejects(runSofficeFileCli(["--convert-to", 'pdf:writer_pdf_Export:{"UseLosslessCompression":false,"Quality":10}', "/input.docx"], {
      filesystem: {...fs, async read(...args) {
        const bytes = await fs.read(...args);
        if (mode === "cancel") controller.abort(failure);
        return bytes;
      }}, signal: controller.signal, limits: mode === "limit" ? {maxOutputBytes: 1} : {},
      stdout: {async write() {}}, stderr: {async write() {}}
    }), error => mode === "cancel" ? error === failure : error instanceof Error && error.message.toLowerCase().includes("limit"));
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
    assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
  } finally {await fs.destroy();}
});

for (const mode of ["read", "write", "allocate", "cancel", "encode"] as const) it(`propagates existing-JPEG ${mode} failures with bounded backing access`, async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController();
  const storage = new PagedStorage({fs, cwd: "/", env: {}, signal: controller.signal});
  const position = await storage.append(jpeg), failure = new Error("JPEG backing interrupted");
  let decoding = false;
  const backing = new Proxy(storage, {get(target, key) {
    if (key === "allocate") return (length: number) => {
      decoding = true;
      if (mode === "allocate") throw failure;
      return target.allocate(length);
    };
    if (key === "read") return (offset: number, length: number) => {
      assert.ok(length <= 16384, "bounded reads");
      if (decoding && mode === "read") throw failure;
      return target.read(offset, length);
    };
    if (key === "write") return (offset: number, bytes: Uint8Array) => {
      assert.ok(bytes.length <= 16384, "bounded writes");
      if (mode === "write") throw failure;
      if (mode === "cancel") controller.abort(failure);
      return target.write(offset, bytes);
    };
    if (key === "append") return (bytes: Uint8Array) => {
      assert.ok(bytes.length <= 16384, "bounded encoded chunks");
      if (mode === "encode") throw failure;
      return target.append(bytes);
    };
    const value = Reflect.get(target, key, target);
    return typeof value === "function" ? value.bind(target) : value;
  }});
  try {
    await assert.rejects(retainPdfImage(backing, {position, size: jpeg.length, width: 144, height: 72}, controller.signal, false, 10), error => error === failure);
    if (mode !== "cancel") for (let offset = 0; offset < jpeg.length; offset += 16384) {
      const length = Math.min(16384, jpeg.length - offset);
      assert.deepEqual(await storage.read(position + offset, length), jpeg.subarray(offset, offset + length));
    }
  } finally {await storage.close(); await fs.destroy();}
});
