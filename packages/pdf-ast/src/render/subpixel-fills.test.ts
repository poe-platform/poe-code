import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { PdfDocument } from "../document.js";
import { renderDisplayListToBitmap } from "./raster.js";

// Poppler 24.02 Splash, recorded with -scale-to <size> -singlefile.
const cases = readFileSync(new URL("./subpixel-rectangles.txt", import.meta.url), "utf8").trim().split("\n");
it.each(cases)("matches Splash's subpixel rectangle: %s", line => {
  const [name, w, h, scale, width, height, bounds, content] = line.split("|");
  const page = PdfDocument.create().addPage([Number(w), Number(h)]);
  page.setRawContentStream(content!);
  const bitmap = page.renderToBitmap({ scale: Number(scale) / Math.max(Number(w), Number(h)) });
  expect([bitmap.width, bitmap.height]).toEqual([Number(width), Number(height)]);
  const [x0, y0, x1, y1] = bounds!.split(",").map(Number);
  const expected = new Uint8Array(bitmap.data.length).fill(255);
  for (let y = y0!; y <= y1!; y++) for (let x = x0!; x <= x1!; x++) {
    const offset = (y * bitmap.width + x) * 4;
    expected[offset + 1] = expected[offset + 2] = 0;
  }
  assert.deepEqual(bitmap.data, expected, name);
});

it("keeps fill rules, larger rectangles and thin clipping geometry unchanged", () => {
  const page = PdfDocument.create().addPage([32, 32]);
  for (const rule of ["f", "f*"]) {
    page.setRawContentStream(`0 g 4 4 24 24 re 8 8 16 16 re ${rule}`);
    const bitmap = page.renderToBitmap({ scale: 1 });
    expect(bitmap.data[(16 * 32 + 16) * 4]).toBe(rule === "f" ? 0 : 255);
    expect(bitmap.data[(6 * 32 + 6) * 4]).toBe(0);
  }
  page.setRawContentStream("4 10 24 .08 re W n 1 0 0 rg 0 0 32 32 re f");
  expect(page.renderToBitmap({ scale: 1 }).data.every(v => v === 255)).toBe(true);
  page.setRawContentStream("1 0 0 rg 4 10 24 .08 re 4 20 24 .08 re f");
  expect(page.renderToBitmap({ scale: 1 }).data.every(v => v === 255)).toBe(true);
});

it("composites adjusted fills once and preserves the Cairo rendering route", () => {
  const page = PdfDocument.create().addPage([32, 32]);
  page.setRawContentStream("1 0 0 rg 4 10 24 .08 re f");
  const display = page.evaluateDisplayList();
  const path = display.paths[0]!;
  const adjusted = { ...path, fillAlpha: .5 };
  const bitmap = renderDisplayListToBitmap({ ...display, operations: [{ kind: "path", value: adjusted }] }, { scale: 1 });
  assert.deepEqual(Array.from(bitmap.data.slice((22 * 32 + 10) * 4, (22 * 32 + 10) * 4 + 4)), [255, 128, 128, 255]);
  const cairo = renderDisplayListToBitmap(display, { scale: 1, cairoSolidColors: true });
  // This route retains its existing sampling; native Cairo has area coverage.
  expect(cairo.data.every(v => v === 255)).toBe(true);
});
