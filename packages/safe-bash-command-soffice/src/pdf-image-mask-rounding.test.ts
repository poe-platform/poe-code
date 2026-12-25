import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { decodePngImage } from "@poe-code/image-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive } from "./index.js";
import reference from "./fixtures/pdf-image-mask-rounding/reference.json" with {type: "json"};

import { docxDocumentPrefix, docxDocumentSuffix, docxInlinePicture, docxMetadata } from "./docx-parts.js";

const encode = (text: string) => new TextEncoder().encode(text);
for (const {kind, placed, width, height} of reference.cases) {
  it(`matches PDF transparency rounding for ${kind} at ${width}x${height}`, async () => {
    const png = readFileSync(new URL(`./fixtures/pdf-image-mask-rounding/${kind}.png`, import.meta.url));
    const expected = decodePngImage(readFileSync(new URL(`./fixtures/pdf-image-mask-rounding/${kind}-${width}x${height}.png`, import.meta.url)));
    const input = createStoredZipArchive({
      ...Object.fromEntries(Object.entries(docxMetadata).map(([name, value]) => [name, encode(value)])),
      "word/document.xml": encode(docxDocumentPrefix + `<w:p><w:r><w:t>Before image</w:t></w:r></w:p><w:p><w:r>${docxInlinePicture(1, placed[0]!, placed[1]!)}</w:r></w:p><w:p><w:r><w:t>After image</w:t></w:r></w:p>` + docxDocumentSuffix),
      "word/_rels/document.xml.rels": encode('<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="image1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/pic.png"/></Relationships>'),
      "word/media/pic.png": png
    });
    const fs = createMemoryFuseFileSystem();
    try {
      await writeFuseFile(fs, "/input.docx", input);
      const displays = [];
      for (const reduce of [false, true]) {
        const filter = JSON.stringify({UseLosslessCompression: {type: "boolean", value: "true"},
          ReduceImageResolution: {type: "boolean", value: String(reduce)}, MaxImageResolution: {type: "long", value: "100"}});
        const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
          ...createCommandArguments(["--headless", "--convert-to", `pdf:writer_pdf_Export:${filter}`, "/input.docx"]),
          signal: new AbortController().signal, stdin: toByteSource(""), stdout: {async write() {}},
          stderr: {async write(bytes) {assert.fail(new TextDecoder().decode(bytes));}}
        });
        assert.equal(result.exitCode, 0);
        assert.deepEqual(await readFuseFile(fs, "/input.docx"), input, "preserve source bytes");
        const pdf = PdfDocument.load(await readFuseFile(fs, "/input.pdf"));
        assert.equal(pdf.pageCount, 1);
        assert.ok(pdf.extractText().includes("Before image"));
        assert.ok(pdf.extractText().includes("After image"));
        const display = pdf.getPage(0).evaluateDisplayList(), image = display.images[0]!;
        assert.equal(display.images.length, 1);
        assert.deepEqual([image.width, image.height], reduce ? [width, height] : [97, 83]);
        assert.deepEqual([image.matrix[0], image.matrix[3]], placed);
        assert.ok(image.decodedRgba);
        const pixels = reduce ? expected.data : decodePngImage(png).data;
        assert.deepEqual(image.decodedRgba.filter((_, i) => i % 4 !== 3), pixels.filter((_, i) => i % 4 !== 3), "exact unpremultiplied RGB");
        assert.deepEqual(image.decodedRgba.filter((_, i) => i % 4 === 3), pixels.filter((_, i) => i % 4 === 3), "exact opacity bytes");
        displays.push(display);
      }
      assert.deepEqual(displays[1]!.images[0]!.matrix, displays[0]!.images[0]!.matrix);
      assert.deepEqual(displays[1]!.glyphs, displays[0]!.glyphs);
    } finally {await fs.destroy();}
  });
}
