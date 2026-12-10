import { mkdirFusePath, readFuseDirectory, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { expect, it } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { PdfDocument } from "../document.js";
import { PdfRetainedDocument } from "../retained-document.js";
import { PdfFileSource } from "../source.js";
import { renderDisplayListToBitmap, type RenderToPngOptions } from "./raster.js";
import { renderRetainedPagePixels } from "./retained-page-pixels.js";

it.each([
  { size: [612, 792], options: { dpi: 75 }, expected: [638, 825] },
  { size: [612, 792], options: { dpi: 100 }, expected: [850, 1100] },
  { size: [612, 792], options: { dpi: 150 }, expected: [1275, 1650] },
  { size: [612, 792], options: { dpi: 300 }, expected: [2550, 3300] },
  { size: [612, 792], options: { dpi: 600 }, expected: [5100, 6600] },
  { size: [792, 612], options: { dpi: 150 }, expected: [1650, 1275] },
  { size: [360, 240], options: { dpi: 150 }, expected: [750, 500] },
  { size: [120, 200], options: { dpiX: 150, dpiY: 75 }, expected: [250, 209] },
  { size: [120, 200], options: { dpiX: 75, dpiY: 150 }, expected: [125, 417] },
  { size: [100, 100], options: { dpi: 150 }, expected: [209, 209] },
  { size: [120.000001, 120], options: { dpi: 150 }, expected: [251, 250] },
  { size: [360, 240], options: { dpi: 150, useCropBox: true }, expected: [250, 125] },
] satisfies { size: [number, number]; options: RenderToPngOptions; expected: number[] }[])(
  "rounds $size points at $options to $expected pixels in both renderers", async ({ size, options, expected }) => {
    const doc = PdfDocument.create(), page = doc.addPage(size);
    if (options.useCropBox) page.setCropBox(0, 0, 120, 60);
    const bitmap = renderDisplayListToBitmap(page.evaluateDisplayList(), options);
    expect([bitmap.width, bitmap.height]).toEqual(expected);

    const fs = createMemoryFuseFileSystem();
    await mkdirFusePath(fs, "/scratch");
    await writeFuseFile(fs, "/in.pdf", doc.save());
    const source = await PdfFileSource.open(fs, "/in.pdf"), storage = { fs: fs, directory: "/scratch" };
    const retained = await PdfRetainedDocument.open(source, storage);
    try {
      const retainedPage = (await retained.pages().next()).value!;
      const pixels = await renderRetainedPagePixels(retainedPage, storage, options);
      expect([pixels.width, pixels.height]).toEqual(expected);
    } finally { await retained.close(); await source.close(); }
    expect(await readFuseDirectory(fs, "/scratch")).toEqual([]);
  }
);
