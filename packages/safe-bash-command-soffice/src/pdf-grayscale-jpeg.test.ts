import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { PagedStorage } from "@poe-code/safe-fs/storage";
import { decodeJpegImage } from "@poe-code/image-ast";
import { PdfDocument, dictGet } from "@poe-code/pdf-ast";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeFileCli } from "./index.js";
import { retainPdfImage } from "./retained-pdf-image.js";

const jpeg = new Uint8Array(readFileSync(new URL("./fixtures/pdf-grayscale-jpeg.jpg", import.meta.url)));
const source = decodeJpegImage(jpeg).data;
const encode = (text: string) => new TextEncoder().encode(text);
const input = createStoredZipArchive({
  "word/document.xml": encode('<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><w:body><w:p><w:r><w:t>Before image</w:t></w:r></w:p><w:p><w:drawing><wp:extent cx="1828800" cy="914400"/><a:blip r:embed="pic"/></w:drawing></w:p><w:p><w:r><w:t>After image</w:t></w:r></w:p></w:body></w:document>'),
  "word/_rels/document.xml.rels": encode('<Relationship Id="pic" Target="media/pic.jpg"/>'),
  "word/media/pic.jpg": jpeg
});

// Original 600x300 grayscale JPEG. Recorded LibreOffice WASM 24.8.8
// (@matbee/libreoffice-converter 2.7.2) emits DeviceGray at Q90/Q10, with
// decoded mean absolute errors of 3.55/10.16; lossless retains the source bytes.
for (const quality of [90, 10]) for (const reduce of [false, true]) for (const lossless of [false, true])
it(`matches grayscale PDF and JPEG components (Q${quality}, reduce=${reduce}, lossless=${lossless})`, async t => {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.docx", input);
    const filter = JSON.stringify({UseLosslessCompression: {type: "boolean", value: String(lossless)},
      Quality: {type: "long", value: String(quality)}, ReduceImageResolution: {type: "boolean", value: String(reduce)},
      MaxImageResolution: {type: "long", value: "150"}});
    const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(["--headless", "--convert-to", `pdf:writer_pdf_Export:${filter}`, "/input.docx"]),
      signal: new AbortController().signal, stdin: toByteSource(""), stdout: {async write() {}},
      stderr: {async write(bytes) {assert.fail(new TextDecoder().decode(bytes));}}
    });
    assert.equal(result.exitCode, 0);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
    const pdf = PdfDocument.load(await readFuseFile(fs, "/input.pdf"));
    assert.equal(pdf.pageCount, 1);
    assert.deepEqual(pdf.extractText().split("\n").filter(Boolean), ["Before image", "After image"]);
    const images = pdf.getPage(0).evaluateDisplayList().images;
    assert.equal(images.length, 1);
    const image = images[0]!;
    assert.deepEqual([image.width, image.height], reduce ? [300, 150] : [600, 300]);
    assert.deepEqual([Math.abs(image.matrix[0]), Math.abs(image.matrix[3])], [144, 72]);
    const stream = [...pdf.cos.objects.values()].map(object => object.value).find(value => {
      if (value.kind !== "stream") return false;
      const subtype = dictGet(value.dict, "Subtype");
      return subtype?.kind === "name" && subtype.decoded === "Image";
    });
    assert.ok(stream?.kind === "stream");
    const compression = dictGet(stream.dict, "Filter"), space = dictGet(stream.dict, "ColorSpace");
    const flate = lossless && reduce;
    assert.equal(compression?.kind === "name" ? compression.decoded : undefined, flate ? "FlateDecode" : "DCTDecode");
    assert.equal(space?.kind === "name" ? space.decoded : undefined, flate ? "DeviceRGB" : "DeviceGray");
    if (!flate) assert.equal(decodeJpegImage(stream.rawBytes).channels, 1);
    if (lossless && !reduce) assert.deepEqual(stream.rawBytes, jpeg);
    assert.ok(image.decodedRgba);
    if (!reduce) {
      // Check each third so a repeated top strip or black lower bands cannot pass.
      for (let third = 0; third < 3; third++) {
        let error = 0;
        for (let pixel = third * 600 * 100; pixel < (third + 1) * 600 * 100; pixel++) {
          for (let channel = 0; channel < 3; channel++) error += Math.abs(image.decodedRgba[pixel * 4 + channel]! - source[pixel * 4 + channel]!);
        }
        error /= 600 * 100 * 3;
        assert.ok(error <= (lossless ? 1 : quality === 90 ? 5 : 12), `third ${third}: MAE ${error}`);
        if (!lossless) assert.ok(error > 0);
        t.diagnostic(`third ${third}: MAE ${error}`);
      }
    }
  } finally {await fs.destroy();}
});

for (const mode of ["limit", "cancel"] as const) it(`preserves grayscale source and previous PDF on ${mode}`, async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController();
  const previous = encode("previous PDF"), failure = new Error("cancel grayscale publication");
  await writeFuseFile(fs, "/input.docx", input);
  await writeFuseFile(fs, "/input.pdf", previous);
  let publishing = false;
  try {
    await assert.rejects(runSofficeFileCli(["--convert-to", 'pdf:writer_pdf_Export:{"UseLosslessCompression":false,"Quality":10,"ReduceImageResolution":true,"MaxImageResolution":150}', "/input.docx"], {
      filesystem: {...fs, async publish(...args: Parameters<NonNullable<typeof fs.publish>>) {
        publishing = true;
        if (mode === "cancel") controller.abort(failure);
        return fs.publish!(...args);
      }}, signal: controller.signal, limits: mode === "limit" ? {maxOutputBytes: 1} : {},
      stdout: {async write() {}}, stderr: {async write() {}}
    }), error => mode === "cancel" ? error === failure : error instanceof Error && error.message.toLowerCase().includes("limit"));
    if (mode === "cancel") assert.ok(publishing);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
    assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
  } finally {await fs.destroy();}
});

it("cancels grayscale JPEG encoding after downsampling with bounded backing access", async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController();
  const storage = new PagedStorage({fs, cwd: "/", env: {}, signal: controller.signal});
  const position = await storage.append(jpeg), failure = new Error("cancel grayscale encoding");
  const backing = new Proxy(storage, {get(target, key) {
    if (key === "read") return (offset: number, length: number) => {
      assert.ok(length <= 16384);
      return target.read(offset, length);
    };
    if (key === "write") return (offset: number, bytes: Uint8Array) => {
      assert.ok(bytes.length <= 16384);
      return target.write(offset, bytes);
    };
    if (key === "append") return (bytes: Uint8Array) => {
      assert.ok(bytes.length <= 16384);
      controller.abort(failure);
      return target.append(bytes);
    };
    const value = Reflect.get(target, key, target);
    return typeof value === "function" ? value.bind(target) : value;
  }});
  try {
    await assert.rejects(retainPdfImage(backing, {position, size: jpeg.length, width: 144, height: 72}, controller.signal, false, 90, 150), error => error === failure);
  } finally {await storage.close(); await fs.destroy();}
});
