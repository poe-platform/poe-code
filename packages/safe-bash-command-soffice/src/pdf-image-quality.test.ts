import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { decodePngImage } from "@poe-code/image-ast";
import { PdfDocument, dictGet } from "@poe-code/pdf-ast";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive } from "./index.js";

it("applies PDF JPEG Quality without changing image geometry or lossless pixels", async () => {
  // The supplied reproduction image, with unrelated document content removed.
  const png = new Uint8Array(readFileSync(new URL("./fixtures/pdf-image-quality.png", import.meta.url)));
  const encode = (text: string) => new TextEncoder().encode(text);
  const input = createStoredZipArchive({
    "word/document.xml": encode('<w:p><w:drawing><wp:extent cx="1828800" cy="914400"/><a:blip r:embed="pic"/></w:drawing></w:p>'),
    "word/_rels/document.xml.rels": encode('<Relationship Id="pic" Target="media/pic.png"/>'),
    "word/media/pic.png": png
  });
  const source = decodePngImage(png).data;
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
    const image = pdf.getPage(0).evaluateDisplayList().images[0]!;
    const stream = [...pdf.cos.objects.values()].map(object => object.value).find(value =>
      value.kind === "stream" && dictGet(value.dict, "Subtype")?.kind === "name" &&
      (dictGet(value.dict, "Subtype") as {decoded: string}).decoded === "Image");
    assert.ok(stream?.kind === "stream");
    const filterName = dictGet(stream.dict, "Filter");
    assert.equal(filterName?.kind === "name" ? filterName.decoded : undefined, lossless ? "FlateDecode" : "DCTDecode");
    for (const [key, expected] of [["Width", 600], ["Height", 300]] as const) {
      const node = dictGet(stream.dict, key);
      assert.equal(node?.kind === "number" ? node.value : undefined, expected);
    }
    assert.equal(image.matrix[0], 144);
    assert.equal(Math.abs(image.matrix[3]), 72);
    let error = 0;
    for (let i = 0; i < source.length; i++) if (i % 4 !== 3) error += Math.abs(image.decodedRgba![i]! - source[i]!);
    if (lossless) assert.deepEqual(image.decodedRgba, source);
    return {size: stream.rawBytes.length, error: error / (600 * 300 * 3), matrix: image.matrix};
  }
  const high = await convert({type: "long", value: "90"});
  const low = await convert({type: "long", value: "10"});
  assert.ok(low.size < high.size, `Quality10 ${low.size} must be smaller than Quality90 ${high.size}`);
  assert.ok(low.error > high.error * 1.5, `Quality10 error ${low.error} must exceed Quality90 ${high.error}`);
  assert.deepEqual(low.matrix, high.matrix);
  assert.deepEqual(await convert({type: "long", value: 10}), low);
  assert.deepEqual(await convert(10), low);
  for (const quality of [undefined, {type: "long", value: "invalid"}, {type: "long", value: 101}]) {
    assert.deepEqual(await convert(quality), high);
  }
  assert.deepEqual(await convert({type: "long", value: "10"}, true), await convert({type: "long", value: "90"}, true));
});
