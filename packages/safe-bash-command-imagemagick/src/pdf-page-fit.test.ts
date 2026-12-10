import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { onTestFinished, expect, it } from "vitest";
import { decodeImage, encodeImage } from "@poe-code/image-ast";
import { PdfDocument, extractDocumentImages } from "@poe-code/pdf-ast";

import { runMagickCli, runMagickCliSync } from "./index.js";

// Native ImageMagick fits in pixel geometry before converting each axis to points.
const cases = [
  { size: [50, 100], geometry: "40x40", density: "72", page: [40, 40], drawn: [20, 40], offset: [0, 0] },
  { size: [100, 50], geometry: "40x40", density: "72", page: [40, 40], drawn: [40, 20], offset: [0, 0] },
  { size: [101, 51], geometry: "40x40", density: "72", page: [40, 40], drawn: [40, 20], offset: [0, 0] },
  { size: [10, 20], geometry: "40x40", density: "72", page: [40, 40], drawn: [10, 20], offset: [0, 0] },
  { size: [50, 100], geometry: "40x40+5+2", density: "72", page: [40, 40], drawn: [20, 40], offset: [5, 2] },
  { size: [50, 100], geometry: "40x40-2-3", density: "72", page: [40, 40], drawn: [20, 40], offset: [-2, -3] },
  { size: [50, 100], geometry: "40x40", density: "144", page: [20, 20], drawn: [10, 20], offset: [0, 0] },
  { size: [50, 100], geometry: "40x40+5+2", density: "144", page: [20, 20], drawn: [10, 20], offset: [5, 2] },
  { size: [50, 100], geometry: "40x40", density: "144x72", page: [20, 40], drawn: [10, 40], offset: [0, 0] },
] as const;
const colors = [[255, 0, 0], [255, 255, 0], [0, 0, 255], [0, 255, 0]];

for (const mode of ["sync", "map", "retained"] as const) {
  for (const { size: [width, height], geometry, density, page, drawn, offset } of cases) {
    it(`${mode} fits ${width}x${height} into PDF page ${geometry} at ${density} DPI without losing image content`, async () => {
      const data = new Uint8Array(width * height * 4);
      for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
        const quadrant = (y < height / 2 ? 0 : 2) + (x < width / 2 ? 0 : 1);
        data.set([...colors[quadrant]!, 255], (y * width + x) * 4);
      }
      const input = encodeImage({ width, height, data, format: "png", space: "srgb", channels: 3,
        depth: "uchar", density: 72, hasAlpha: false }, { format: "png" }).data;
      const files = new Map([["/input.png", input]]), filesystem = createMemoryFuseFileSystem();
      onTestFinished(() => filesystem.destroy());
      await writeFuseFile(filesystem, "/input.png", input);
      const args = ["/input.png", "+repage", "-density", density, "-page", geometry, "/out.pdf"];
      const result = mode === "sync" ? runMagickCliSync(args, files)
        : await runMagickCli(args, mode === "map" ? files : { filesystem:filesystem, cwd: "/" });
      expect(result).toMatchObject({ exitCode: 0 });
      const bytes = mode === "retained" ? await readFuseFile(filesystem, "/out.pdf") : files.get("/out.pdf")!;
      const document = PdfDocument.load(bytes);
      expect(document.getPage(0).getSize()).toEqual({ width: page[0], height: page[1] });
      const embedded = extractDocumentImages(document.cos).find(image => image.type === "image")!;
      expect([embedded.width, embedded.height]).toEqual([width, height]);
      expect(embedded.xPpi).toBeCloseTo(width * 72 / drawn[0], 4);
      expect(embedded.yPpi).toBeCloseTo(height * 72 / drawn[1], 4);
      const rendered = decodeImage(bytes);
      const pixel = (x: number, y: number) => Array.from(rendered.data.subarray((y * rendered.width + x) * 4, (y * rendered.width + x) * 4 + 3));
      for (const [quadrant, color] of colors.entries()) {
        const x = Math.floor(offset[0] + drawn[0] * (quadrant % 2 ? 0.75 : 0.25));
        const y = Math.floor(page[1] - offset[1] - drawn[1] * (quadrant < 2 ? 0.75 : 0.25));
        expect(pixel(x, y)).toEqual(color);
      }
      expect(pixel(page[0] - 1, 0)).toEqual([255, 255, 255]);
    });
  }
}
