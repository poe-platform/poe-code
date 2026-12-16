import { expect, it } from "vitest";
import { PdfDocument } from "../document.js";
import { renderDisplayListToBitmap } from "./raster.js";

it("keeps default coverage and gives Cairo fast vectors a coarser grid", () => {
  const page = PdfDocument.create().addPage([64, 32]);
  page.setRawContentStream("0 g 1.13 1.21 m 61.73 9.26 l 4.18 15.12 l h f");
  const list = page.evaluateDisplayList();
  const normal = renderDisplayListToBitmap(list, { scale: 1 });
  for (const cairoAntialias of ["default", "gray", "subpixel", "good", "best"] as const)
    expect(renderDisplayListToBitmap(list, { scale: 1, cairoAntialias })).toEqual(normal);
  const fast = renderDisplayListToBitmap(list, { scale: 1, cairoAntialias: "fast" });
  expect(fast.data).not.toEqual(normal.data);
  expect(new Set(fast.data).size).toBeLessThan(new Set(normal.data).size);
});

it("uses refined grayscale coverage for Cairo LCD font hints", () => {
  const page = PdfDocument.create().addPage([64, 32]);
  page.drawText("Hello", { x: 2.3, y: 18.2, size: 10 });
  const list = page.evaluateDisplayList(), normal = renderDisplayListToBitmap(list, { scale: 1 });
  for (const cairoAntialias of ["subpixel", "best"] as const) {
    const actual = renderDisplayListToBitmap(list, { scale: 1, cairoAntialias });
    expect(actual.data).not.toEqual(normal.data);
    for (let i = 0; i < actual.data.length; i += 4) {
      expect(actual.data[i]).toBe(actual.data[i + 1]);
      expect(actual.data[i]).toBe(actual.data[i + 2]);
    }
  }
});

it("disables font painting and font clipping at evaluation, without hiding vectors", () => {
  const doc = PdfDocument.create(), page = doc.addPage([64, 32]);
  page.drawText("Hello", { x: 2.3, y: 18.2, size: 10 });
  const warnings: string[] = []; doc.cos.onWarning = message => warnings.push(message);
  expect(page.evaluateDisplayList({ useFreeType: false }).glyphs).toEqual([]);
  expect(warnings).toEqual(["Couldn't create a font for 'Helvetica'"]);
  expect(page.evaluateDisplayList().glyphs).toHaveLength(5);
  page.setRawContentStream("q BT /F1 10 Tf 7 Tr 2 18 Td (Hello) Tj ET 0 0 1 rg 0 0 64 32 re f Q");
  const bitmap = renderDisplayListToBitmap(page.evaluateDisplayList({ useFreeType: false }), { scale: 1 });
  for (let at = 0; at < bitmap.data.length; at += 4)
    expect([...bitmap.data.subarray(at, at + 4)]).toEqual([0, 0, 255, 255]);
});
