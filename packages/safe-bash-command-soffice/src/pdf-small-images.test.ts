import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { decodePngImage } from "@poe-code/image-ast";
import { PdfDocument, dictGet } from "@poe-code/pdf-ast";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, readZipArchiveEntries, runSofficeFileCli } from "./index.js";

// Fixtures retain the reproduction document, image relationship and original PNG;
// unrelated styles and package metadata are omitted.
// Recorded @matbee/libreoffice-converter 2.7.2 (LibreOffice WASM 24.8.8):
// these imported PNGs stay Flate below 32 pixels in either dimension; exactly
// 32 pixels permits JPEG. Both opaque and alpha=128 controls use 144x72pt.
for (const [width, height, jpegAllowed] of [[16, 96, false], [31, 96, false], [32, 96, true], [96, 31, false], [96, 32, true]] as const)
for (const alpha of ["opaque", "alpha"]) {
  const input = new Uint8Array(readFileSync(new URL(`./fixtures/pdf-small-images/${width}x${height}-${alpha}.docx`, import.meta.url)));
  const source = decodePngImage(readZipArchiveEntries(input).get("word/media/image1.png")!).data;
  for (const lossless of [true, false]) it(`exports ${width}x${height} ${alpha} PNG with lossless=${lossless}`, async () => {
    const fs = createMemoryFuseFileSystem();
    try {
      await writeFuseFile(fs, "/input.docx", input);
      const filter = JSON.stringify({UseLosslessCompression: {type: "boolean", value: String(lossless)},
        ReduceImageResolution: {type: "boolean", value: "false"}, Quality: {type: "long", value: "90"}});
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
      const stream = [...pdf.cos.objects.values()].map(object => object.value).find(value => {
        if (value.kind !== "stream") return false;
        const space = dictGet(value.dict, "ColorSpace");
        return space?.kind === "name" && space.decoded === "DeviceRGB";
      });
      assert.ok(stream?.kind === "stream");
      const compression = dictGet(stream.dict, "Filter");
      const jpeg = !lossless && jpegAllowed;
      assert.equal(compression?.kind === "name" ? compression.decoded : undefined, jpeg ? "DCTDecode" : "FlateDecode");
      assert.ok(image.decodedRgba);
      assert.deepEqual(image.decodedRgba.filter((_, i) => i % 4 === 3), source.filter((_, i) => i % 4 === 3));
      if (!jpeg) assert.deepEqual(image.decodedRgba, source);
    } finally {await fs.destroy();}
  });
}

for (const mode of ["limit", "cancel"] as const) it(`preserves small-image source and previous output on ${mode}`, async () => {
  const input = new Uint8Array(readFileSync(new URL("./fixtures/pdf-small-images/31x96-alpha.docx", import.meta.url)));
  const fs = createMemoryFuseFileSystem(), controller = new AbortController();
  const previous = new TextEncoder().encode("previous PDF"), failure = new Error("cancel small-image publication");
  await writeFuseFile(fs, "/input.docx", input);
  await writeFuseFile(fs, "/input.pdf", previous);
  let publishing = false;
  try {
    await assert.rejects(runSofficeFileCli(["--convert-to", 'pdf:writer_pdf_Export:{"UseLosslessCompression":false,"Quality":90}', "/input.docx"], {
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
