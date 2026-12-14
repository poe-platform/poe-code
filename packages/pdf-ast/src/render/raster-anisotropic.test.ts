import { mkdirFusePath, readFuseDirectory, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { PagedStorage } from "@poe-code/safe-fs/storage";
import { expect, it } from "vitest";
import { cosArray, cosNumber, dictSet } from "../ast.js";
import { PdfMemoryBudget } from "../memory-budget.js";
import { PdfDocument } from "../document.js";
import { PdfRetainedDocument } from "../retained-document.js";
import { PdfFileSource } from "../source.js";
import { renderDisplayListToBitmap, renderDisplayListToBitmapSteps } from "./raster.js";
import { renderRetainedPagePixels } from "./retained-page-pixels.js";

function redBounds(data: Uint8Array, width: number) {
  const bounds = [Infinity, Infinity, 0, 0];
  for (let i = 0; i < data.length; i += 4) if (data[i]! > 200 && data[i + 1]! < 30 && data[i + 2]! < 30) {
    const x = i / 4 % width, y = Math.floor(i / 4 / width);
    bounds[0] = Math.min(bounds[0]!, x); bounds[1] = Math.min(bounds[1]!, y);
    bounds[2] = Math.max(bounds[2]!, x + 1); bounds[3] = Math.max(bounds[3]!, y + 1);
  }
  return bounds;
}

for (const rotation of [0, 90, 270]) for (const antialias of [true, false]) for (const cropped of [false, true]) {
  it(`paints unequal DPI coordinates directly: rotation=${rotation}, AA=${antialias}, crop=${cropped}`, async () => {
    const doc = PdfDocument.create(), page = doc.addPage([120, 80]);
    const ox = cropped ? -15 : 0, oy = cropped ? 25 : 0;
    dictSet(page.pageDict, "MediaBox", cosArray([ox, oy, ox + 120, oy + 80].map(value => cosNumber(value))));
    dictSet(page.pageDict, "Rotate", cosNumber(rotation));
    if (cropped) page.setCropBox(ox, oy, ox + 90, oy + 60);
    page.drawRect({ x: ox + 10, y: oy + 10, width: 20, height: 10, fill: { r: 1, g: 0, b: 0 } });
    const options = { dpiX: 48, dpiY: 216, useCropBox: cropped, antialiasVector: antialias };
    const w = cropped ? 60 : 80, h = cropped ? 180 : 240;
    const bounds = rotation === 90 ? [30, 7, 60, 20] : rotation === 270 ? [h - 60, w - 20, h - 30, w - 7] : [7, h - 60, 20, h - 30];
    const dimensions = rotation === 0 ? [w, h] : [h, w];
    const list = page.evaluateDisplayList();
    const bitmap = renderDisplayListToBitmap(list, options);
    expect([bitmap.width, bitmap.height]).toEqual(dimensions);
    expect(redBounds(bitmap.data, bitmap.width)).toEqual(bounds);
    const steps = renderDisplayListToBitmapSteps(list, options);
    let step = steps.next(); while (!step.done) { await Promise.resolve(); step = steps.next(); }
    expect(redBounds(step.value.data, step.value.width)).toEqual(bounds);
    const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, "/scratch"); await writeFuseFile(fs, "/in.pdf", doc.save());
    const memoryBudget = new PdfMemoryBudget(8 * 1024 * 1024);
    const source = await PdfFileSource.open(fs, "/in.pdf"), storage = { fs, directory: "/scratch", memoryBudget };
    const retained = await PdfRetainedDocument.open(source, storage);
    const backing = new PagedStorage({ fs, cwd: "/scratch", env: {}, signal: new AbortController().signal }, 1);
    try {
      const retainedPage = (await retained.pages().next()).value!;
      for (const imageStorage of [undefined, backing]) {
        const image = await renderRetainedPagePixels(retainedPage, storage, { ...options, ...(imageStorage ? { imageStorage } : {}), tileSize: 16, chunkBytes: 1024, maxPixelWorkingBytes: 7168 });
        expect([image.width, image.height]).toEqual(dimensions);
        const chunks = []; for await (const chunk of image.pixels) chunks.push(chunk);
        expect(redBounds(Buffer.concat(chunks), image.width)).toEqual(bounds);
      }
    } finally { await backing.close(); await retained.close(); await source.close(); }
    expect(await readFuseDirectory(fs, "/scratch")).toEqual([]);
    expect(memoryBudget.liveBytes).toBe(0);
  });
}

it.each([72, 216])("preserves independent equal-DPI geometry at %i DPI", dpi => {
  const doc = PdfDocument.create(), page = doc.addPage([120, 80]);
  page.drawRect({ x: 10, y: 10, width: 20, height: 10, fill: { r: 1, g: 0, b: 0 } });
  const bitmap = renderDisplayListToBitmap(page.evaluateDisplayList(), { dpi });
  expect([bitmap.width, bitmap.height]).toEqual([120 * dpi / 72, 80 * dpi / 72]);
  expect(redBounds(bitmap.data, bitmap.width)).toEqual([10, 60, 30, 70].map(value => value * dpi / 72));
});
