import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { PagedStorage } from "@poe-code/safe-fs/storage";
import { PdfDocument, encodePng } from "@poe-code/pdf-ast";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive } from "./index.js";
import { retainPdfImage } from "./retained-pdf-image.js";
import reference from "./fixtures/pdf-image-device-grid/reference.json" with {type: "json"};

import { docxDocumentPrefix, docxDocumentSuffix, docxInlinePicture, docxMetadata } from "./docx-parts.js";

const encode = (text: string) => new TextEncoder().encode(text);
for (const {kind, placed, snapped, width, height, rgbSha256} of reference.cases)
for (const size of [placed, snapped]) it(`matches recorded device-grid RGB for ${kind} at ${size.join("x")}pt`, async () => {
  const fs = createMemoryFuseFileSystem();
  const input = createStoredZipArchive({
    ...Object.fromEntries(Object.entries(docxMetadata).map(([name, value]) => [name, encode(value)])),
    "word/document.xml": encode(docxDocumentPrefix + `<w:p><w:r><w:t>Before</w:t></w:r></w:p><w:p><w:r>${docxInlinePicture(1, size[0]!, size[1]!)}</w:r></w:p><w:p><w:r><w:t>After</w:t></w:r></w:p>` + docxDocumentSuffix),
    "word/_rels/document.xml.rels": encode('<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="image1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/pic.png"/></Relationships>'),
    "word/media/pic.png": readFileSync(new URL(`./fixtures/pdf-image-device-grid/${kind}.png`, import.meta.url))
  });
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
      const display = PdfDocument.load(await readFuseFile(fs, "/input.pdf")).getPage(0).evaluateDisplayList();
      assert.equal(display.images.length, 1);
      const image = display.images[0]!;
      assert.deepEqual([image.width, image.height], reduce ? [width, height] : [97, 83]);
      assert.deepEqual([image.matrix[0], image.matrix[3]], size);
      assert.ok(image.decodedRgba);
      if (reduce) assert.equal(createHash("sha256").update(image.decodedRgba.filter((_, i) => i % 4 !== 3)).digest("hex"), rgbSha256);
      displays.push(display);
    }
    assert.deepEqual(displays[1]!.images[0]!.matrix, displays[0]!.images[0]!.matrix);
    assert.deepEqual(displays[1]!.glyphs, displays[0]!.glyphs);
  } finally {await fs.destroy();}
});

// Independent sizing controls from the pinned PDF writer's 96-DPI device mapping:
// one device pixel is 0.75pt; halfway sizes round up before the DPI cap and tolerance.
for (const [width, height, resolution, crop, expected] of [
  [100, 26.624, 100, undefined, [43, 36]],
  [100, 26.625, 100, undefined, [44, 38]],
  [100, 26.626, 100, undefined, [44, 38]],
  [35.624, 100, 100, undefined, [49, 42]],
  [35.625, 100, 100, undefined, [50, 43]],
  [35.626, 100, 100, undefined, [50, 43]],
  [35.28, 26.64, 51, undefined, [22, 19]],
  [35.28, 26.64, 72, undefined, [32, 27]],
  [35.28, 26.64, 150, undefined, [66, 56]],
  [35.28, 26.64, 300, undefined, [97, 83]],
  [35.28, 26.64, 0, undefined, [97, 83]],
  [35.28, 26.64, 49, undefined, [97, 83]],
  [35.28, 26.64, 50, undefined, [97, 83]],
  [67.124, 72, 100, undefined, [93, 79]],
  [67.125, 72, 100, undefined, [97, 83]],
  [100, 56.624, 100, undefined, [91, 78]],
  [100, 56.625, 100, undefined, [97, 83]],
  [17.64, 26.64, 100, [50000, 0, 0, 0], [44, 38]],
  [35.28, 13.32, 100, [0, 0, 0, 50000], [44, 38]],
  [-35.28, -26.64, 100, undefined, [44, 38]]
] as const) it(`maps ${width}x${height}pt through the device before ${resolution} DPI reduction (crop=${crop})`, async () => {
  const fs = createMemoryFuseFileSystem(), signal = new AbortController().signal;
  const storage = new PagedStorage({fs, cwd: "/", env: {}, signal});
  const png = encodePng({width: 97, height: 83, data: new Uint8Array(97 * 83 * 4).fill(255)});
  const position = await storage.append(png);
  try {
    const image = {position, size: png.length, width, height, ...(crop ? {crop} : {})};
    const before = structuredClone(image);
    const result = await retainPdfImage(storage, image, signal, true, 90, resolution);
    assert.ok(result);
    assert.deepEqual([result.width, result.height], expected);
    assert.deepEqual(image, before, "device mapping must not change physical placement or crop");
    assert.deepEqual(await storage.read(position, png.length), png);
  } finally {await storage.close(); await fs.destroy();}
});
