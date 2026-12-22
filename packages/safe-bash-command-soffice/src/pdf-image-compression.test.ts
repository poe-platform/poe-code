import assert from "node:assert/strict";
import { it } from "node:test";
import { inflateSync } from "node:zlib";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { PdfDocument, encodePng, dictGet } from "@poe-code/pdf-ast";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive } from "./index.js";

for (const lossless of [true, false]) for (const alpha of [false, true]) {
  it(`exports PNG compression lossless=${lossless}, alpha=${alpha} through the command`, async () => {
    const width = 600, height = 300;
    const pixels = Uint8Array.from({length: width * height * 4}, (_, i) => {
      const pixel = Math.floor(i / 4), x = pixel % width, y = Math.floor(pixel / width);
      return i % 4 === 3 ? alpha ? x % 256 : 255 : i % 4 === 0 ? x % 256 : i % 4 === 1 ? y % 256 : (x + y) % 256;
    });
    const encode = (text: string) => new TextEncoder().encode(text);
    const input = createStoredZipArchive({
      "word/document.xml": encode('<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><w:body><w:p><w:drawing><wp:extent cx="1828800" cy="914400"/><a:blip r:embed="pic"/></w:drawing></w:p></w:body></w:document>'),
      "word/_rels/document.xml.rels": encode('<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="pic" Target="media/pic.png"/></Relationships>'),
      "word/media/pic.png": encodePng({width, height, data: pixels.slice()})
    });
    const fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/input.docx", input);
    const filter = JSON.stringify({UseLosslessCompression: {type: "boolean", value: String(lossless)}, ReduceImageResolution: {type: "boolean", value: "false"}});
    const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(["--headless", "--convert-to", `pdf:writer_pdf_Export:${filter}`, "/input.docx"]),
      signal: new AbortController().signal, stdin: toByteSource(""), stdout: {async write() {}},
      stderr: {async write(bytes) {assert.fail(new TextDecoder().decode(bytes));}}
    });
    assert.equal(result.exitCode, 0);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
    const pdf = PdfDocument.load(await readFuseFile(fs, "/input.pdf"));
    const streams = [...pdf.cos.objects.values()].map(object => object.value).filter(value => value.kind === "stream");
    const stream = streams.find(value => dictGet(value.dict, "ColorSpace")?.kind === "name" && (dictGet(value.dict, "ColorSpace") as {decoded: string}).decoded === "DeviceRGB")!;
    assert.ok(stream);
    const filterName = dictGet(stream.dict, "Filter");
    assert.equal(filterName?.kind === "name" ? filterName.decoded : undefined, lossless ? "FlateDecode" : "DCTDecode");
    const widthNode = dictGet(stream.dict, "Width");
    assert.equal(widthNode?.kind === "number" ? widthNode.value : undefined, width);
    const heightNode = dictGet(stream.dict, "Height");
    assert.equal(heightNode?.kind === "number" ? heightNode.value : undefined, height);
    if (lossless) assert.deepEqual(new Uint8Array(inflateSync(stream.rawBytes)), pixels.filter((_, i) => i % 4 !== 3));
    const image = pdf.getPage(0).evaluateDisplayList().images[0]!;
    assert.equal(image.matrix[0], 144);
    assert.equal(Math.abs(image.matrix[3]), 72);
    assert.deepEqual(image.decodedRgba!.filter((_, i) => i % 4 === 3), pixels.filter((_, i) => i % 4 === 3));
    if (lossless) assert.deepEqual(image.decodedRgba, pixels);
    else {
      assert.ok(stream.rawBytes.length < width * height * 3);
      let error = 0;
      for (let i = 0; i < pixels.length; i++) error += Math.abs(image.decodedRgba![i]! - pixels[i]!);
      assert.ok(error / pixels.length < 10, "JPEG retains the image content");
    }
  });
}
