import { expect, it } from "vitest";
import { PdfDocument } from "../document.js";
import { renderDisplayListWindowSteps } from "./raster.js";

// Both B* borders from qpdf's examples/qtest/set-form-values/form-out.pdf.
it.each([
  [120.5, 689, 143.3, 20.8],
  [110.7, 375.4, 243.5, 24],
])("retains every side of the filled form rectangle at %s,%s", (x, y, width, height) => {
  const page = PdfDocument.create().addPage([612, 792]);
  page.setRawContentStream(`0 G 1 1 1 rg .1 w ${x} ${y} ${width} ${height} re B*`);
  for (const scale of [1, 2]) {
    const bitmap = page.renderToBitmap({ scale, thinLineMode: "none" });
    const red = (px: number, py: number) => bitmap.data[(py * bitmap.width + px) * 4];
    const left = Math.round((x - .05) * scale), right = Math.round((x + width - .05) * scale);
    const top = Math.round((792 - y - height - .05) * scale), bottom = Math.round((792 - y - .05) * scale);
    for (let px = left + 2; px < right - 1; px++) {
      expect(red(px, top), `top ${px} at ${scale}x`).toBe(0);
      expect(red(px, bottom), `bottom ${px} at ${scale}x`).toBe(0);
    }
    for (let py = top + 2; py < bottom - 1; py++) {
      expect(red(left, py), `left ${py} at ${scale}x`).toBe(0);
      expect(red(right, py), `right ${py} at ${scale}x`).toBe(0);
    }
    expect(red(left + 4, top + 4)).toBe(255);
    expect(red(left - 2, top + 4)).toBe(255);
  }
});

it.each([0, .05, .125, .25, .5, .75, .95])("keeps joined fractional borders and their colored interior at offset %s", offset => {
  const page = PdfDocument.create().addPage([32, 32]);
  const x = 5 + offset, y = 8 + offset;
  for (const join of [0, 1, 2]) {
    page.setRawContentStream(`0 G 1 .5 0 rg .1 w ${join} j ${x} ${y} m ${x + 20} ${y} l ${x + 20} ${y + 12} l ${x} ${y + 12} l h B*`);
    const bitmap = page.renderToBitmap({ scale: 1, thinLineMode: "none" });
    const red = (px: number, py: number) => bitmap.data[(py * bitmap.width + px) * 4];
    for (const py of [Math.round(32 - y - 12 - .05), Math.round(32 - y - .05)]) expect(red(15, py)).toBe(0);
    for (const px of [Math.round(x - .05), Math.round(x + 20 - .05)]) expect(red(px, 18)).toBe(0);
    expect(Array.from(bitmap.data.subarray((18 * 32 + 15) * 4, (18 * 32 + 15) * 4 + 4))).toEqual([255, 128, 0, 255]);
  }
});

it("does not expand a narrow hole inside a thick stroke", () => {
  const page = PdfDocument.create().addPage([32, 32]);
  page.setRawContentStream("0 G 2 w 8.825 8 2.6 16 re S");
  const bitmap = page.renderToBitmap({ scale: 1, thinLineMode: "none" });
  expect(bitmap.data[(16 * 32 + 10) * 4]).toBe(128);
});

it("keeps clipped transformed borders identical across raster windows", () => {
  const page = PdfDocument.create().addPage([64, 32]);
  page.setRawContentStream("8 0 40 32 re W n 2 0 0 .5 0 0 cm 0 G .1 w 2.25 8.5 20 40 re S");
  const bitmap = page.renderToBitmap({ scale: 1, thinLineMode: "none" });
  const work = renderDisplayListWindowSteps(page.evaluateDisplayList(), { x: 6, y: 5, width: 44, height: 25 }, { scale: 1, thinLineMode: "none" });
  let step = work.next();
  while (!step.done) step = work.next();
  for (let y = 0; y < step.value.height; y++) {
    expect(step.value.data.subarray(y * 44 * 4, (y + 1) * 44 * 4))
      .toEqual(bitmap.data.subarray(((y + 5) * 64 + 6) * 4, ((y + 5) * 64 + 50) * 4));
  }
  expect(bitmap.data[(8 * 64 + 7) * 4]).toBe(255);
  expect(bitmap.data[(8 * 64 + 8) * 4]).toBe(0);
  expect(bitmap.data[(16 * 64 + 44) * 4]).toBe(0);
});
