import { expect, test } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { mkdirFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { PagedStorage } from "@poe-code/safe-fs/storage";
import { PdfDocument } from "../document.js";
import { PdfRetainedDocument } from "../retained-document.js";
import { PdfFileSource } from "../source.js";
import { renderRetainedPagePixels } from "./retained-page-pixels.js";

// Native inclusive bounds at scale 1/2; the fractional cases ensure that only
// floating-point noise is snapped, preserving actual subpixel placement.
const cases = [
  { rotation: 0, bounds: [[55, 7, 71, 23], [56, 8, 72, 24], [56, 8, 72, 24]] },
  { rotation: 90, bounds: [[40, 55, 56, 71], [40, 56, 56, 72], [39, 56, 55, 72]] },
  { rotation: 180, bounds: [[24, 40, 40, 56], [24, 40, 40, 56], [23, 39, 39, 55]] },
  { rotation: 270, bounds: [[7, 24, 23, 40], [8, 24, 24, 40], [8, 23, 24, 39]] },
] as const;

test.each(cases)("retains image endpoints across small tiles at $rotation degrees", async ({ rotation, bounds }) => {
  for (const [index, delta] of [-1e-5, 0, 1e-5].entries()) {
    const doc = PdfDocument.create(), page = doc.addPage([192, 128]);
    page.setRotation(rotation);
    page.drawImage(doc.embedRgbImage(1, 1, Uint8Array.of(255, 0, 0)), { x: 112 + delta, y: 80 - delta, width: 32, height: 32 });
    const options = { dpi: 36 * (1 - Number.EPSILON), splashImageSampling: true };
    const bitmap = page.renderToBitmap(options);
    const [left, top, right, bottom] = bounds[index]!;
    const expected = new Uint8Array(bitmap.data.length).fill(255);
    for (let y = top; y <= bottom; y++) for (let x = left; x <= right; x++) {
      const at = (y * bitmap.width + x) * 4;
      expected[at + 1] = expected[at + 2] = 0;
    }
    expect(bitmap.data.findIndex((value, at) => value !== expected[at]), `buffered delta=${delta}`).toBe(-1);
    const fs = createMemoryFuseFileSystem();
    await mkdirFusePath(fs, "/scratch");
    await writeFuseFile(fs, "/in.pdf", doc.save());
    const source = await PdfFileSource.open(fs, "/in.pdf"), storage = { fs, directory: "/scratch" };
    const retained = await PdfRetainedDocument.open(source, storage);
    const backing = new PagedStorage({ fs, cwd: "/scratch", env: {}, signal: new AbortController().signal }, 1);
    try {
      const retainedPage = (await retained.pages().next()).value!;
      for (const imageStorage of [undefined, backing]) {
        const image = await renderRetainedPagePixels(retainedPage, storage, { ...options, ...(imageStorage ? { imageStorage } : {}), tileSize: 8 });
        expect([image.width, image.height]).toEqual([bitmap.width, bitmap.height]);
        const chunks = [];
        for await (const chunk of image.pixels) chunks.push(chunk);
        const actual = new Uint8Array(Buffer.concat(chunks));
        expect(actual.findIndex((value, at) => value !== expected[at]), `retained delta=${delta}, stored=${!!imageStorage}`).toBe(-1);
      }
    } finally { await backing.close(); await retained.close(); await source.close(); await fs.destroy(); }
  }
});
