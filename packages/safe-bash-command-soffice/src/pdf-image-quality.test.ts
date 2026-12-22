import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { decodePngImage } from "@poe-code/image-ast";
import { PdfDocument, dictGet, encodePng } from "@poe-code/pdf-ast";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive } from "./index.js";

for (const alpha of [false, true]) it(`applies PDF JPEG Quality without changing image geometry or alpha (transparent=${alpha})`, async () => {
  // The supplied reproduction image, with unrelated document content removed.
  const png = new Uint8Array(readFileSync(new URL("./fixtures/pdf-image-quality.png", import.meta.url)));
  const source = decodePngImage(png).data;
  for (let i = 3; i < source.length; i += 4) source[i] = alpha ? Math.round((Math.floor(i / 4) % 600) * 255 / 599) : 255;
  const encode = (text: string) => new TextEncoder().encode(text);
  const input = createStoredZipArchive({
    "word/document.xml": encode('<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><w:body><w:p><w:r><w:t>Before image</w:t></w:r></w:p><w:p><w:drawing><wp:extent cx="1828800" cy="914400"/><a:blip r:embed="pic"/></w:drawing></w:p><w:p><w:r><w:t>After image</w:t></w:r></w:p></w:body></w:document>'),
    "word/_rels/document.xml.rels": encode('<Relationship Id="pic" Target="media/pic.png"/>'),
    "word/media/pic.png": encodePng({width: 600, height: 300, data: source.slice()})
  });
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/input.docx", input);
  async function convert(quality: unknown, lossless = false) {
    const filter = JSON.stringify({UseLosslessCompression: {type: "boolean", value: String(lossless)},
      Quality: quality, ReduceImageResolution: {type: "boolean", value: "false"}});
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
    const image = pdf.getPage(0).evaluateDisplayList().images[0]!;
    const stream = [...pdf.cos.objects.values()].map(object => object.value).find(value =>
      value.kind === "stream" && dictGet(value.dict, "ColorSpace")?.kind === "name" &&
      (dictGet(value.dict, "ColorSpace") as {decoded: string}).decoded === "DeviceRGB");
    assert.ok(stream?.kind === "stream");
    const filterName = dictGet(stream.dict, "Filter");
    assert.equal(filterName?.kind === "name" ? filterName.decoded : undefined, lossless ? "FlateDecode" : "DCTDecode");
    for (const [key, expected] of [["Width", 600], ["Height", 300]] as const) {
      const node = dictGet(stream.dict, key);
      assert.equal(node?.kind === "number" ? node.value : undefined, expected);
    }
    assert.equal(image.matrix[0], 144);
    assert.equal(Math.abs(image.matrix[3]), 72);
    assert.equal(dictGet(stream.dict, "SMask")?.kind, alpha ? "ref" : undefined);
    assert.deepEqual(image.decodedRgba!.filter((_, i) => i % 4 === 3), source.filter((_, i) => i % 4 === 3));
    let error = 0;
    for (let i = 0; i < source.length; i++) if (i % 4 !== 3) error += Math.abs(image.decodedRgba![i]! - source[i]!);
    if (lossless) assert.deepEqual(image.decodedRgba, source);
    return {size: stream.rawBytes.length, error: error / (600 * 300 * 3), matrix: image.matrix};
  }
  const high = await convert({type: "long", value: "90"});
  const low = await convert({type: "long", value: "10"});
  assert.ok(high.error > 0 && high.error < 10, `Quality90 preserves uncomposited RGB colors (error ${high.error})`);
  assert.ok(low.size < high.size, `Quality10 ${low.size} must be smaller than Quality90 ${high.size}`);
  assert.ok(low.error > high.error * 1.5, `Quality10 error ${low.error} must exceed Quality90 ${high.error}`);
  assert.deepEqual(low.matrix, high.matrix);
  assert.deepEqual(await convert({type: "long", value: 10}), low);
  assert.deepEqual(await convert(10), low);
  const defaults = await convert({type: "long", value: "80"});
  for (const quality of [undefined, {type: "long", value: "invalid"}, {type: "long", value: 101}]) {
    assert.deepEqual(await convert(quality), defaults);
  }
  assert.deepEqual(await convert({type: "long", value: "10"}, true), await convert({type: "long", value: "90"}, true));
});
