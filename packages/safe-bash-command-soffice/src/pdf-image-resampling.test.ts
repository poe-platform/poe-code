import assert from "node:assert/strict";
import { it } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { PdfDocument, encodePng } from "@poe-code/pdf-ast";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive } from "./index.js";
import reference from "./fixtures/pdf-image-resampling.json" with {type: "json"};

import { docxDocumentPrefix, docxDocumentSuffix, docxInlinePicture, docxMetadata } from "./docx-parts.js";

const encode = (text: string) => new TextEncoder().encode(text);
function document(kind: string, size: number) {
  const data = Uint8Array.from({length: 96 * 96 * 4}, (_, i) => {
    if (i % 4 === 3) return 255;
    const coordinate = kind === "step-y" ? Math.floor(i / (96 * 4)) : Math.floor(i / 4) % 96;
    return kind.startsWith("step") ? coordinate >= 48 ? 255 : 0 : kind === "line-x" ? coordinate === 48 ? 255 : 0 : Math.round(coordinate * 255 / 95);
  });
  const placed = size * 72 / 100; // 100 DPI, expressed in points.
  return {data, input: createStoredZipArchive({
    ...Object.fromEntries(Object.entries(docxMetadata).map(([name, value]) => [name, encode(value)])),
    "word/document.xml": encode(docxDocumentPrefix + `<w:p><w:r><w:t>Before</w:t></w:r></w:p><w:p><w:r>${docxInlinePicture(1, placed, placed)}</w:r></w:p><w:p><w:r><w:t>After</w:t></w:r></w:p>` + docxDocumentSuffix),
    "word/_rels/document.xml.rels": encode('<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="image1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/pic.png"/></Relationships>'),
    "word/media/pic.png": encodePng({width: 96, height: 96, data: data.slice()})
  })};
}

for (const {kind, size, samples} of reference.cases) it(`matches LibreOffice PDF samples for ${kind}, 96 → ${size}`, async () => {
  const fs = createMemoryFuseFileSystem(), {input, data} = document(kind, size);
  await writeFuseFile(fs, "/input.docx", input);
  try {
    const displays = [];
    for (const reduce of [false, true]) {
      const filter = JSON.stringify({UseLosslessCompression: true, ReduceImageResolution: reduce, MaxImageResolution: 100});
      const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
        ...createCommandArguments(["--headless", "--convert-to", `pdf:writer_pdf_Export:${filter}`, "/input.docx"]),
        signal: new AbortController().signal, stdin: toByteSource(""), stdout: {async write() {}},
        stderr: {async write(bytes) {assert.fail(new TextDecoder().decode(bytes));}}
      });
      assert.equal(result.exitCode, 0);
      assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
      const pdf = PdfDocument.load(await readFuseFile(fs, "/input.pdf"));
      assert.equal(pdf.pageCount, 1);
      const display = pdf.getPage(0).evaluateDisplayList(), image = display.images[0]!;
      assert.equal(display.images.length, 1);
      assert.deepEqual([image.width, image.height], reduce ? [size, size] : [96, 96]);
      assert.ok(image.decodedRgba);
      if (!reduce) assert.equal(Buffer.compare(image.decodedRgba, data), 0);
      else {
        const expected = Uint8Array.from({length: size * size * 4}, (_, i) => i % 4 === 3 ? 255
          : samples[kind === "step-y" ? Math.floor(i / (size * 4)) : Math.floor(i / 4) % size]!);
        assert.deepEqual(Array.from(image.decodedRgba.filter((_, i) => i % 4 === 0 && (kind === "step-y" ? Math.floor(i / 4) % size === 0 : i < size * 4))), samples);
        assert.equal(Buffer.compare(image.decodedRgba, expected), 0);
      }
      displays.push(display);
    }
    assert.deepEqual(displays[1]!.images[0]!.matrix, displays[0]!.images[0]!.matrix);
    assert.deepEqual(displays[1]!.glyphs, displays[0]!.glyphs);
  } finally {await fs.destroy();}
});
