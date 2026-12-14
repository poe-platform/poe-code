import { expect, it, vi } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { mkdirFusePath, readFuseDirectory, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { cosArray, cosDict, cosName, cosNumber, cosStream, dictSet, PdfDocument, PdfFileSource, PdfRetainedDocument, PdfRetainedDecodedImage } from "../index.js";
import * as filters from "../cos/filter-stream.js";
import { encodeFlate } from "../cos/filters.js";

it.each([false, true])("lists external Flate dictionaries without decoding samples (encrypted=%s)", async encrypted => {
  const doc = PdfDocument.create(), page = doc.addPage([600, 600]);
  const samples = Uint8Array.from({ length: 64 * 64 * 3 }, (_, at) => [32, 64, 128][at % 3]!);
  const compressed = encodeFlate(samples);
  const ref = doc.cos.allocateObject(cosStream(cosDict({
    Type: cosName("XObject"), Subtype: cosName("Image"),
    Width: doc.cos.allocateObject(cosNumber(64)), Height: doc.cos.allocateObject(cosNumber(64)),
    ColorSpace: doc.cos.allocateObject(cosName("DeviceRGB")), BitsPerComponent: doc.cos.allocateObject(cosNumber(8)),
    Filter: doc.cos.allocateObject(cosArray([doc.cos.allocateObject(cosName("FlateDecode"))])),
  }), compressed));
  dictSet(page.getResourcesDict(), "XObject", cosDict({ Im: ref }));
  page.setRawContentStream("q 500 0 0 500 0 0 cm /Im Do Q");
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/scratch");
  await writeFuseFile(fs, "/in.pdf", doc.save(encrypted ? { encrypt: { revision: 3, userPassword: "secret" } } : undefined));
  const decode = filters.decodePdfStreamChunks;
  let decodedBytes = 0;
  const spy = vi.spyOn(filters, "decodePdfStreamChunks").mockImplementation(async function* (...args) {
    for await (const bytes of decode(...args)) { if (!args[2]?.raw) decodedBytes += bytes.length; yield bytes; }
  });
  const storage = { fs, directory: "/scratch" };
  const source = await PdfFileSource.open(fs, "/in.pdf");
  const document = await PdfRetainedDocument.open(source, storage, { password: encrypted ? "secret" : "" });
  try {
    for await (const occurrence of document.images({ separateMasks: true })) {
      decodedBytes = 0;
      const image = await PdfRetainedDecodedImage.open(document, occurrence, storage, { applyMasks: false });
      try {
        expect([image.width, image.height, image.bitsPerComponent, image.color.colorSpace, image.color.components, image.encoding])
          .toEqual([64, 64, 8, "rgb", 3, "image"]);
        expect(decodedBytes).toBe(0);
        decodedBytes = 0;
        let rows = 0;
        for await (const row of image.rows()) {
          expect(row).toEqual(Uint8Array.from({ length: 64 * 4 }, (_, at) => [32, 64, 128, 255][at % 4]!));
          rows++;
        }
        expect(rows).toBe(64);
        expect(decodedBytes).toBeGreaterThanOrEqual(samples.length);
      } finally { await image.close(); }
    }
  } finally { spy.mockRestore(); await document.close(); await source.close(); }
  expect(await readFuseDirectory(fs, "/scratch")).toEqual([]);
});
