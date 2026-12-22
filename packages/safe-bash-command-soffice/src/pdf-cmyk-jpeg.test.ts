import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { PagedStorage } from "@poe-code/safe-fs/storage";
import { decodeJpegImage, decodePngImage, readJpegMetadataFromSource } from "@poe-code/image-ast";
import { PdfDocument, dictGet } from "@poe-code/pdf-ast";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeFileCli } from "./index.js";
import { retainPdfImage } from "./retained-pdf-image.js";

const encode = (text: string) => new TextEncoder().encode(text);
const fixture = (name: string) => new Uint8Array(readFileSync(new URL(`./fixtures/pdf-cmyk-jpeg/${name}`, import.meta.url)));
const adobe = fixture("adobe.jpg");
const document = (jpeg: Uint8Array) => createStoredZipArchive({
  "word/document.xml": encode('<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><w:body><w:p><w:r><w:t>Before image</w:t></w:r></w:p><w:p><w:drawing><wp:extent cx="1828800" cy="914400"/><a:blip r:embed="pic"/></w:drawing></w:p><w:p><w:r><w:t>After image</w:t></w:r></w:p></w:body></w:document>'),
  "word/_rels/document.xml.rels": encode('<Relationship Id="pic" Target="media/pic.jpg"/>'),
  "word/media/pic.jpg": jpeg
});

for (const name of ["adobe", "ordinary", "rgb"] as const) {
  const jpeg = fixture(`${name}.jpg`), input = document(jpeg);
  const width = name === "ordinary" ? 64 : 200, height = name === "ordinary" ? 64 : 100;
  // Recorded LibreOffice WASM 24.8.8 lossless RGB artwork, not a second decoder oracle.
  // Ordinary CMYK (85,170,255,153) has nonzero K and resolves to RGB (68,34,0).
  const expected = name === "adobe" ? decodePngImage(fixture("reference.png")).data
    : name === "ordinary" ? Uint8Array.from({length: width * height * 4}, (_, i) => [68, 34, 0, 255][i % 4]!)
    : decodeJpegImage(jpeg).data;
  for (const quality of [undefined, 90, 10]) it(`preserves ${name} JPEG colors in ${quality === undefined ? "lossless" : `Q${quality}`} PDF`, async t => {
    const fs = createMemoryFuseFileSystem(), lossless = quality === undefined;
    try {
      await writeFuseFile(fs, "/input.docx", input);
      const filter = JSON.stringify({UseLosslessCompression: {type: "boolean", value: String(lossless)},
        ReduceImageResolution: {type: "boolean", value: "false"}, Quality: {type: "long", value: String(quality ?? 90)}});
      const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
        ...createCommandArguments(["--headless", "--convert-to", `pdf:writer_pdf_Export:${filter}`, "/input.docx"]),
        signal: new AbortController().signal, stdin: toByteSource(""), stdout: {async write() {}},
        stderr: {async write(bytes) {assert.fail(new TextDecoder().decode(bytes));}}
      });
      assert.equal(result.exitCode, 0);
      assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
      const pdf = PdfDocument.load(await readFuseFile(fs, "/input.pdf"));
      assert.equal(pdf.pageCount, 1);
      assert.ok(pdf.extractText().includes("Before image"));
      assert.ok(pdf.extractText().includes("After image"));
      const images = pdf.getPage(0).evaluateDisplayList().images;
      assert.equal(images.length, 1);
      const image = images[0]!;
      assert.deepEqual([image.width, image.height], [width, height]);
      assert.deepEqual([Math.abs(image.matrix[0]), Math.abs(image.matrix[3])], [144, 72]);
      assert.ok(image.decodedRgba);
      const actual = Uint8Array.from(image.decodedRgba);
      assert.equal(actual.length, expected.length);
      let error = 0;
      for (let i = 0; i < expected.length; i++) {
        if (i % 4 === 3) assert.equal(actual[i], 255);
        else error += Math.abs(actual[i]! - expected[i]!);
      }
      error /= width * height * 3;
      t.diagnostic(`RGB MAE ${error}`);
      if (lossless && name !== "rgb") assert.equal(error, 0, "lossless RGB matches the source-converted reference exactly");
      else assert.ok(error < (quality === 10 ? 12 : 3), `normal RGB compression error, got ${error}`);
      const stream = [...pdf.cos.objects.values()].map(object => object.value).find(value => {
        if (value.kind !== "stream") return false;
        const subtype = dictGet(value.dict, "Subtype");
        return subtype?.kind === "name" && subtype.decoded === "Image";
      });
      assert.ok(stream?.kind === "stream");
      const space = dictGet(stream.dict, "ColorSpace");
      assert.equal(space?.kind === "name" ? space.decoded : undefined, "DeviceRGB");
      const compression = dictGet(stream.dict, "Filter"), dct = !lossless || name === "rgb";
      assert.equal(compression?.kind === "name" ? compression.decoded : undefined, dct ? "DCTDecode" : "FlateDecode");
      assert.equal(dictGet(stream.dict, "SMask"), undefined);
      if (dct) {
        const metadata = await readJpegMetadataFromSource({size: stream.rawBytes.length,
          async read(position, length) {return stream.rawBytes.subarray(position, position + length);}}, new AbortController().signal);
        assert.equal(metadata.channels, 3, "JPEG components must agree with DeviceRGB");
      }
      if (lossless && name === "rgb") assert.deepEqual(stream.rawBytes, jpeg);
    } finally {await fs.destroy();}
  });
}

for (const lossless of [true, false]) for (const mode of ["limit", "cancel"] as const)
it(`keeps CMYK source and previous output on ${mode} (lossless=${lossless})`, async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController();
  const input = document(adobe), previous = encode("previous PDF"), failure = new Error("cancel CMYK publication");
  await writeFuseFile(fs, "/input.docx", input);
  await writeFuseFile(fs, "/input.pdf", previous);
  let publishing = false;
  try {
    await assert.rejects(runSofficeFileCli(["--convert-to", `pdf:writer_pdf_Export:${JSON.stringify({UseLosslessCompression: lossless, Quality: 10})}`, "/input.docx"], {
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

for (const lossless of [true, false]) for (const mode of ["success", "read", "write", "allocate", "cancel", "encode"] as const)
it(`uses bounded CMYK backing and propagates ${mode} (lossless=${lossless})`, async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController();
  const storage = new PagedStorage({fs, cwd: "/", env: {}, signal: controller.signal});
  const position = await storage.append(adobe), failure = new Error("CMYK backing interrupted");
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
    const converted = retainPdfImage(backing, {position, size: adobe.length, width: 144, height: 72}, controller.signal, lossless, 10);
    if (mode === "success") {
      assert.equal((await converted)?.components, 3);
      assert.ok(decoding, "CMYK cannot bypass RGB decoding");
    } else await assert.rejects(converted, error => error === failure);
    if (mode !== "cancel") assert.deepEqual(await storage.read(position, adobe.length), adobe);
  } finally {await storage.close(); await fs.destroy();}
});
