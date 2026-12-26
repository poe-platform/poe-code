import { expect, it } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { mkdirFusePath, readFuseDirectory, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { PagedStorage } from "@poe-code/safe-fs/storage";
import { cosArray, cosNumber, dictSet } from "../ast.js";
import { PdfDocument } from "../document.js";
import { PdfRetainedDocument } from "../retained-document.js";
import { PdfFileSource } from "../source.js";
import { renderDisplayListToBitmap } from "./raster.js";
import { renderRetainedPagePixels } from "./retained-page-pixels.js";

for (const rotation of [90, 180, 270] as const) for (const useCropBox of [false, true]) {
  it(`anchors reversed axes to continuous edges across small retained tiles (${rotation}, crop=${useCropBox})`, async () => {
    const doc = PdfDocument.create(), page = doc.addPage([16, 16]);
    dictSet(page.pageDict, "MediaBox", cosArray([10, 20, 26, 36].map(value => cosNumber(value))));
    page.setRotation(rotation);
    page.setCropBox(11, 20.7, 24, 33.7);
    page.setRawContentStream(useCropBox ? "1 0 0 rg 11 20.7 13 13 re f" : "1 0 0 rg 10 20 16 16 re f");
    const options = { dpi: 120, useCropBox };
    const expected = renderDisplayListToBitmap(page.evaluateDisplayList(), options);
    // Ceil(16 * 5/3) = 27; Ceil(13 * 5/3) = 22. The continuous
    // right/bottom PDF edges map to the first row/column after reversal.
    const size = useCropBox ? 22 : 27;
    expect([expected.width, expected.height]).toEqual([size, size]);
    const points: readonly [number, number][] = rotation === 90 ? [[0, 5]] : rotation === 270 ? [[5, 0]] : [[0, 5], [5, 0]];
    for (const [x, y] of points) {
      const at = (y * size + x) * 4;
      expect([...expected.data.subarray(at, at + 4)]).toEqual([255, 0, 0, 255]);
    }
    const fs = createMemoryFuseFileSystem();
    await mkdirFusePath(fs, "/scratch");
    await writeFuseFile(fs, "/input", doc.save());
    const source = await PdfFileSource.open(fs, "/input"), storage = { fs, directory: "/scratch" };
    const retained = await PdfRetainedDocument.open(source, storage);
    const backing = new PagedStorage({ fs, cwd: "/scratch", env: {}, signal: new AbortController().signal }, 1);
    try {
      const retainedPage = (await retained.pages().next()).value!;
      for (const imageStorage of [undefined, backing]) {
        const image = await renderRetainedPagePixels(retainedPage, storage, {
          ...options, ...(imageStorage ? { imageStorage } : {}), tileSize: 8, chunkBytes: 64,
          maxPixelWorkingBytes: 8 * 8 * 4 + 64 * 6,
        });
        expect([image.width, image.height]).toEqual([size, size]);
        const chunks = [];
        for await (const chunk of image.pixels) {
          expect(chunk.length).toBeLessThanOrEqual(64);
          chunks.push(chunk);
        }
        expect(new Uint8Array(Buffer.concat(chunks))).toEqual(expected.data);
      }
    } finally { await backing.close(); await retained.close(); await source.close(); }
    expect(await readFuseDirectory(fs, "/scratch")).toEqual([]);
  });
}
