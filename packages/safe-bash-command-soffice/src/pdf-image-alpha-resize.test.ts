import assert from "node:assert/strict";
import { it } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { PdfDocument, encodePng } from "@poe-code/pdf-ast";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive } from "./index.js";

// LibreOffice WASM 24.8.8 retains RGB (125, 73, 191) and each alpha exactly
// when reducing these constant 96x96 fields to 48x48 at 100 DPI (32 through 255).
// Zero additionally checks the fully transparent endpoint.
for (const alpha of [0, 32, 64, 128, 192, 254, 255]) for (const reduce of [false, true]) {
  it(`preserves constant image RGB and mask with alpha=${alpha}, reduce=${reduce}`, async () => {
    const encode = (text: string) => new TextEncoder().encode(text);
    const rgba = [125, 73, 191, alpha];
    const input = createStoredZipArchive({
      "word/document.xml": encode('<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><w:body><w:p><w:r><w:t>Before image</w:t></w:r></w:p><w:p><w:r><w:drawing><wp:inline><wp:extent cx="438912" cy="438912"/><a:graphic><a:graphicData><pic:pic><pic:blipFill><a:blip r:embed="image"/></pic:blipFill></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r></w:p><w:p><w:r><w:t>After image</w:t></w:r></w:p></w:body></w:document>'),
      "word/_rels/document.xml.rels": encode('<Relationships><Relationship Id="image" Target="media/image.png"/></Relationships>'),
      "word/media/image.png": encodePng({width: 96, height: 96, data: Uint8Array.from({length: 96 * 96 * 4}, (_, i) => rgba[i % 4]!)})
    });
    const fs = createMemoryFuseFileSystem();
    try {
      await writeFuseFile(fs, "/input.docx", input);
      const filter = JSON.stringify({UseLosslessCompression: {type: "boolean", value: "true"},
        ReduceImageResolution: {type: "boolean", value: String(reduce)}, MaxImageResolution: {type: "long", value: "100"}});
      const result = await createSofficeCommand().execute({
        command: "soffice", cwd: "/", env: {}, fs,
        ...createCommandArguments(["--headless", "--convert-to", `pdf:writer_pdf_Export:${filter}`, "/input.docx"]),
        signal: new AbortController().signal, stdin: toByteSource(""),
        stdout: {async write() {}}, stderr: {async write(bytes) {assert.fail(new TextDecoder().decode(bytes));}}
      });
      assert.equal(result.exitCode, 0);
      assert.deepEqual(await readFuseFile(fs, "/input.docx"), input, "preserve source bytes");
      const pdf = PdfDocument.load(await readFuseFile(fs, "/input.pdf"));
      assert.equal(pdf.pageCount, 1);
      assert.ok(pdf.extractText().includes("Before image"));
      assert.ok(pdf.extractText().includes("After image"));
      const images = pdf.getPage(0).evaluateDisplayList().images;
      assert.equal(images.length, 1);
      const image = images[0]!, size = reduce ? 48 : 96;
      assert.deepEqual([image.width, image.height], [size, size]);
      assert.deepEqual([image.matrix[0], image.matrix[3]], [34.56, 34.56]);
      assert.ok(image.decodedRgba);
      assert.equal(image.decodedRgba.length, size * size * 4);
      for (let i = 0; i < image.decodedRgba.length; i += 4) {
        assert.deepEqual([...image.decodedRgba.subarray(i, i + 4)], rgba, `decoded RGB and soft mask at pixel ${i / 4}`);
      }
    } finally {await fs.destroy();}
  });
}
