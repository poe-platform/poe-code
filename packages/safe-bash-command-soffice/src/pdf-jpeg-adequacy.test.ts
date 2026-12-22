import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { PagedStorage } from "@poe-code/safe-fs/storage";
import { PdfDocument } from "@poe-code/pdf-ast";
import { decodeJpegImage } from "@poe-code/image-ast";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive } from "./index.js";
import { retainPdfImage } from "./retained-pdf-image.js";

const source10 = new Uint8Array(readFileSync(new URL("./fixtures/pdf-source-q10.jpg", import.meta.url)));
const source95 = new Uint8Array(readFileSync(new URL("./fixtures/pdf-existing-jpeg-quality.jpg", import.meta.url)));

// Recorded LibreOffice WASM controls: only Q10 -> Q90 and lossless retain bytes.
for (const source of [source10, source95]) for (const quality of [0, 90, 10]) {
  it(`exports source ${source.length} bytes at ${quality || "lossless"} with WASM JPEG retention semantics`, async () => {
    const encode = (text: string) => new TextEncoder().encode(text);
    const input = createStoredZipArchive({
      "word/document.xml": encode('<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><w:body><w:p><w:r><w:t>Before image</w:t></w:r></w:p><w:p><w:drawing><wp:extent cx="1828800" cy="914400"/><a:blip r:embed="pic"/></w:drawing></w:p><w:p><w:r><w:t>After image</w:t></w:r></w:p></w:body></w:document>'),
      "word/_rels/document.xml.rels": encode('<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="pic" Target="media/pic.jpg"/></Relationships>'),
      "word/media/pic.jpg": source
    });
    const fs = createMemoryFuseFileSystem();
    try {
      await writeFuseFile(fs, "/input.docx", input);
      const filter = JSON.stringify({UseLosslessCompression: quality === 0, Quality: quality || 90, ReduceImageResolution: false});
      const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
        ...createCommandArguments(["--headless", "--convert-to", `pdf:writer_pdf_Export:${filter}`, "/input.docx"]),
        signal: new AbortController().signal, stdin: toByteSource(""), stdout: {async write() {}},
        stderr: {async write(bytes) {assert.fail(new TextDecoder().decode(bytes));}}
      });
      assert.equal(result.exitCode, 0);
      assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
      const pdf = PdfDocument.load(await readFuseFile(fs, "/input.pdf"));
      assert.ok(pdf.extractText().includes("Before image"));
      assert.ok(pdf.extractText().includes("After image"));
      const image = pdf.getPage(0).evaluateDisplayList().images[0]!;
      assert.equal(image.matrix[0], 144); assert.equal(Math.abs(image.matrix[3]), 72);
      const streams = [...pdf.cos.objects.values()].map(object => object.value).filter(value =>
        value.kind === "stream" && value.rawBytes[0] === 255 && value.rawBytes[1] === 216);
      assert.equal(streams.length, 1);
      const stream = streams[0]!;
      assert.ok(stream.kind === "stream");
      const decoded = decodeJpegImage(stream.rawBytes);
      assert.equal(decoded.width, 600); assert.equal(decoded.height, 300);
      if (!quality || source === source10 && quality === 90) {
        assert.ok(Buffer.from(stream.rawBytes).equals(Buffer.from(source)), "preserve original JPEG bytes");
        assert.ok(Buffer.from(decoded.data).equals(Buffer.from(decodeJpegImage(source).data)), "preserve decoded pixels");
      } else {
        assert.notDeepEqual(stream.rawBytes, source);
        // Re-encoding at the same quality can preserve the decoded samples.
        if (source !== source10 || quality !== 10) assert.notDeepEqual(decoded.data, decodeJpegImage(source).data);
        if (source === source95) assert.ok(stream.rawBytes.length < source.length);
      }
    } finally {await fs.destroy();}
  });
}

for (const [quality, ratio] of [[100, 400], [95, 700], [90, 1000], [85, 1200], [80, 1500], [76, 1500]] as const) {
  for (const above of [false, true]) it(`uses the strict integer compression ratio boundary at Q${quality} (above=${above})`, async () => {
    // Trailing JPEG bytes change native stream size without changing its decoded samples.
    const source = new Uint8Array(Math.floor(600 * 300 * 400 / (ratio + (above ? 1 : 0))));
    source.set(source10);
    const fs = createMemoryFuseFileSystem(), signal = new AbortController().signal;
    const storage = new PagedStorage({fs, cwd: "/", env: {}, signal});
    try {
      const position = await storage.append(source);
      const result = await retainPdfImage(storage, {position, size: source.length, width: 144, height: 72}, signal, false, quality);
      assert.ok(result);
      assert.equal(result.position === position, above);
      for (let offset = 0; offset < source.length; offset += 16384) {
        const chunk = source.subarray(offset, offset + 16384);
        assert.deepEqual(await storage.read(position + offset, chunk.length), chunk);
      }
    } finally {await storage.close(); await fs.destroy();}
  });
}

for (const mode of ["crop", "reduction", "quality75"] as const) it(`does not bypass JPEG encoding for ${mode}`, async () => {
  const fs = createMemoryFuseFileSystem(), signal = new AbortController().signal;
  const storage = new PagedStorage({fs, cwd: "/", env: {}, signal});
  try {
    const position = await storage.append(source10);
    const result = await retainPdfImage(storage, {position, size: source10.length, width: 144, height: 72,
      ...(mode === "crop" ? {crop: [10000, 0, 0, 0] as [number, number, number, number]} : {})},
    signal, false, mode === "quality75" ? 75 : 90, mode === "reduction" ? 600 : 0);
    assert.ok(result);
    assert.notEqual(result.position, position);
    assert.deepEqual([result.width, result.height], [600, 300]);
    assert.deepEqual(await storage.read(position, source10.length), source10);
  } finally {await storage.close(); await fs.destroy();}
});
