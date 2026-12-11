import { expect, it } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { mkdirFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { cosArray, cosNumber, dictGet, dictSet } from "../ast.js";
import { PdfDocument } from "../document.js";
import { PdfRetainedDocument } from "../retained-document.js";
import { PdfFileSource } from "../source.js";
import { type RenderToPngOptions, renderDisplayListToBitmap, renderDisplayListWindowSteps, renderDisplayListToSvg, renderRetainedPageToSvg } from "./raster.js";
import { renderRetainedPagePixels } from "./retained-page-pixels.js";

for (const resolution of [{ dpi: 144 }, { dpiX: 144, dpiY: 72 }, { scale: 0.5 }] satisfies RenderToPngOptions[])
for (const unit of [undefined, 1, 2, 0.5]) for (const rotation of [0, 90, 180, 270] as const) for (const crop of [false, true]) {
  it(`renders physical units once: UserUnit=${unit}, rotation=${rotation}, crop=${crop}, ${JSON.stringify(resolution)}`, async () => {
    const doc = PdfDocument.create(), page = doc.addPage();
    dictSet(page.pageDict, "MediaBox", cosArray([-10, -20, 170, 100].map(value => cosNumber(value))));
    dictSet(page.pageDict, "CropBox", cosArray([10, 0, 110, 80].map(value => cosNumber(value))));
    if (unit !== undefined) dictSet(page.pageDict, "UserUnit", cosNumber(unit));
    page.setRotation(rotation);
    page.setRawContentStream("1 0 0 rg 20 10 20 20 re f");
    const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, "/scratch"); await writeFuseFile(fs, "/input", doc.save());
    const storage = { fs, directory: "/scratch" }, source = await PdfFileSource.open(fs, "/input");
    const retained = await PdfRetainedDocument.open(source, storage);
    try {
      const retainedPage = (await retained.pages().next()).value!;
      const options = { ...resolution, useCropBox: crop, antialiasVector: false };
      const factorX = (unit ?? 1) * (resolution.scale ?? (resolution.dpiX ?? resolution.dpi ?? 72) / 72);
      const factorY = (unit ?? 1) * (resolution.scale ?? (resolution.dpiY ?? resolution.dpi ?? 72) / 72);
      const w = (crop ? 100 : 180) * factorX, h = (crop ? 80 : 120) * factorY;
      const width = rotation % 180 ? h : w, height = rotation % 180 ? w : h;
      const x = (crop ? 20 : 40) * factorX, y = (crop ? 60 : 80) * factorY;
      const px = rotation === 90 ? h - 1 - y : rotation === 180 ? w - 1 - x : rotation === 270 ? y : x;
      const py = rotation === 90 ? x : rotation === 180 ? h - 1 - y : rotation === 270 ? w - 1 - x : y;
      const display = page.evaluateDisplayList();
      const bitmap = renderDisplayListToBitmap(display, options);
      const streamed = await renderRetainedPagePixels(retainedPage, storage, options);
      const chunks = []; for await (const chunk of streamed.pixels) chunks.push(chunk);
      for (const image of [bitmap, { ...streamed, data: new Uint8Array(Buffer.concat(chunks)) }]) {
        expect([image.width, image.height]).toEqual([width, height]);
        expect([...image.data.slice((py * width + px) * 4, (py * width + px) * 4 + 4)]).toEqual([255, 0, 0, 255]);
        expect([...image.data.slice(0, 4)]).toEqual([255, 255, 255, 255]);
      }
      const svgChunks = []; for await (const chunk of renderRetainedPageToSvg(retainedPage, storage, options)) svgChunks.push(chunk);
      for (const svg of [renderDisplayListToSvg(display, options), Buffer.concat(svgChunks).toString()]) {
        expect(svg).toContain(`width="${width}" height="${height}"`);
      }
    } finally { await retained.close(); await source.close(); }
  });
}

for (const unit of [0, -1, 2]) it(`reads only the page UserUnit and resolves indirect values: ${unit}`, async () => {
  const doc = PdfDocument.create(), page = doc.addPage([40, 30]);
  const parent = doc.cos.resolve(dictGet(page.pageDict, "Parent"));
  if (parent?.kind !== "dict") throw new Error("Missing page parent");
  dictSet(parent, "UserUnit", cosNumber(5));
  expect(page.evaluateDisplayList().userUnit).toBe(1);
  dictSet(page.pageDict, "UserUnit", doc.cos.allocateObject(cosNumber(unit)));
  const expected = unit > 0 ? unit : 1;
  const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, "/scratch"); await writeFuseFile(fs, "/input", doc.save());
  const source = await PdfFileSource.open(fs, "/input"), retained = await PdfRetainedDocument.open(source, { fs, directory: "/scratch" });
  try {
    const retainedPage = (await retained.pages().next()).value!;
    expect((await retainedPage.attributes()).userUnit).toBe(expected);
    expect(page.evaluateDisplayList().userUnit).toBe(expected);
  } finally { await retained.close(); await source.close(); }
});

it("applies physical scaling to zero-origin SVG paints and raster windows", () => {
  const doc = PdfDocument.create(), page = doc.addPage([40, 30]);
  dictSet(page.pageDict, "UserUnit", cosNumber(2));
  page.setRawContentStream("1 0 0 rg 10 10 10 10 re f");
  const display = page.evaluateDisplayList();
  const svg = renderDisplayListToSvg(display, { dpi: 144 });
  expect(svg).toContain('width="160" height="120" viewBox="0 0 80 60"');
  expect(svg).toContain('<g transform="matrix(2 0 0 2 0 0)">');
  expect(svg).toContain('</g>\n</g>');
  const steps = renderDisplayListWindowSteps(display, { x: 50, y: 50, width: 10, height: 10 }, { dpi: 144 });
  let result = steps.next(); while (!result.done) result = steps.next();
  expect([...result.value.data.slice(0, 4)]).toEqual([255, 0, 0, 255]);
  expect(renderDisplayListToSvg(display, { dimensionUnit: "pt" })).toContain('width="80pt" height="60pt"');
});
