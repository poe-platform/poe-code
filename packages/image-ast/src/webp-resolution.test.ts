import { createMemoryFuseFileSystem, readFuseFile } from "@poe-code/safe-fs/core";
import { onTestFinished, expect, it } from "vitest";
import { PdfDocument } from "@poe-code/pdf-ast";

import { PagedStorage } from "@poe-code/safe-fs/storage";
import { decodeImage, decodeImageToStorage, encodeImage, readImageMetadata, tryImageFile } from "./index.js";
import { encodeWebpImage } from "./codecs/webp.js";

for (const retained of [false, true]) for (const unit of ["inch", "cm", "unknown", undefined] as const) {
  it(`preserves WebP resolution through PNG, TIFF and PDF (retained=${retained}, unit=${unit})`, async () => {
    const resolution = unit === undefined ? undefined : { x: 180, y: 90, unit };
    const bytes = encodeWebpImage({
      width: 8, height: 6, data: new Uint8Array(8 * 6 * 4).fill(255),
      format: "webp", space: "srgb", channels: 3, depth: "uchar",
      hasAlpha: false, density: resolution ? 180 : 72, ...(resolution ? { resolution } : {})
    }, { lossless: true, synthesizeExif: unit !== undefined });
    const fs = createMemoryFuseFileSystem();
    onTestFinished(() => fs.destroy());
    const signal = new AbortController().signal;
    const storage = new PagedStorage({ fs: fs, cwd: "/", env: {}, signal });
    try {
      const image = retained
        ? await decodeImageToStorage({ size: bytes.length, async read(at, length) { return bytes.subarray(at, at + length); } }, storage, signal)
        : decodeImage(bytes);
      expect(image.resolution).toEqual(resolution);
      expect(image.magickUnits).toBeUndefined();
      for (const format of ["png", "tiff", "pdf"] as const) {
        let output: Uint8Array;
        if ("position" in image) {
          await tryImageFile({ image, storage, async close() {} }, `/output.${format}`,
            { filesystem:fs, workingDirectory: "/" }, { format });
          output = await readFuseFile(fs, `/output.${format}`);
        } else output = encodeImage(image, { format }).data;
        if (format === "pdf") {
          const page = PdfDocument.load(output).getPage(0), scale = unit === "cm" ? 2.54 : 1;
          expect(page.width).toBeCloseTo(resolution ? 8 * 72 / (180 * scale) : 8, 4);
          expect(page.height).toBeCloseTo(resolution ? 6 * 72 / (90 * scale) : 6, 4);
        } else {
          const metadata = readImageMetadata(output);
          if (!resolution) expect(metadata.resolution).toBeUndefined();
          else if (format === "tiff" || unit === "unknown") expect(metadata.resolution).toEqual(resolution);
          else {
            expect(metadata.resolution?.unit).toBe("meter");
            expect(metadata.resolution?.x).toBe(unit === "cm" ? 18000 : 7086);
            expect(metadata.resolution?.y).toBe(unit === "cm" ? 9000 : 3543);
          }
        }
      }
    } finally { await storage.close(); }
  });
}
