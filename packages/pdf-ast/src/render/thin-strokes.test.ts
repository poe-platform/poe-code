import { expect, it } from "vitest";
import { PdfDocument } from "../document.js";
import { renderDisplayListWindowSteps } from "./raster.js";

it.each([555.29999, 555.3, 555.30001])("keeps solid stroke rounding stable across raster window origins at %s", x => {
  const page = PdfDocument.create().addPage([560, 80]);
  page.setRawContentStream(`0 G .1 w 1 j q 1 0 0 1 ${x} 73.5 cm 0 0 m 0 -66.7 l S Q`);
  const options = { scale: 2, thinLineMode: "solid" as const };
  const crop = { x: 96, y: 0, width: 1024, height: 160 };
  const expected = page.renderToBitmap({ ...options, cropRect: crop });
  const work = renderDisplayListWindowSteps(page.evaluateDisplayList(), crop, options);
  let step = work.next();
  while (!step.done) step = work.next();
  expect(step.value.data.length).toBe(expected.data.length);
  expect(step.value.data.findIndex((value, index) => value !== expected.data[index])).toBe(-1);
});

// Poppler rounds the lower stroke edge and keeps at least one device pixel,
// even with -thinlinemode none. Positions cover both sides of pixel boundaries.
it.each([0, 0.05, 0.1, 0.125, 0.2, 0.25, 0.5, 0.75, 0.95])("keeps fractional axis strokes at offset %s", offset => {
  const page = PdfDocument.create().addPage([32, 32]);
  const position = 8 + offset;
  page.setRawContentStream(`0 G .1 w 2 ${32 - position} m 14 ${32 - position} l S ${position} 2 m ${position} 14 l S`);
  const bitmap = page.renderToBitmap({ scale: 1, thinLineMode: "none" });
  const at = Math.round(position - 0.05);
  for (let along = 3; along < 13; along++) {
    expect(bitmap.data[(at * 32 + along) * 4], `horizontal ${along}`).toBe(0);
    expect(bitmap.data[((32 - along) * 32 + at) * 4], `vertical ${along}`).toBe(0);
  }
  for (const neighbor of [at - 1, at + 1]) {
    expect(bitmap.data[(neighbor * 32 + 4) * 4]).toBe(255);
    expect(bitmap.data[(24 * 32 + neighbor) * 4]).toBe(255);
  }
});

it.each(["none", "solid"] as const)("adjusts transformed strokes across raster windows and clipping in %s mode", thinLineMode => {
  const page = PdfDocument.create().addPage([32, 32]);
  page.setRawContentStream("4 0 20 32 re W n 2 0 0 0.5 0 0 cm 0 G .1 w 1 47.5 m 15 47.5 l S");
  const display = page.evaluateDisplayList();
  const work = renderDisplayListWindowSteps(display, { x: 3, y: 7, width: 23, height: 3 }, { scale: 1, thinLineMode });
  let step = work.next();
  while (!step.done) step = work.next();
  const image = step.value;
  for (let x = 0; x < image.width; x++) {
    expect(image.data[(image.width + x) * 4]).toBe(x >= 1 && x < 21 ? 0 : 255);
  }
});

// Native Poppler 26.08 shape-mode samples: device alignment is unchanged,
// and opacity is truncated to an 8-bit value without a minimum-opacity floor.
it.each([0, .05, .1, .125, .2, .25, .5, .75, .95])("shades independent fractional strokes at offset %s", offset => {
  for (const scale of [1, 2]) {
    const page = PdfDocument.create().addPage([32, 32]);
    const position = 8 + offset;
    page.setRawContentStream(`0 G .06 w 1 J 2 ${32 - position} m 14 ${32 - position} l S ${position} 2 m ${position} 14 l S`);
    const bitmap = page.renderToBitmap({ scale, thinLineMode: "shape" });
    const at = Math.round((position - .03) * scale);
    const expected = 255 - Math.floor(.06 * scale * 255);
    expect(bitmap.data[(at * bitmap.width + 4 * scale) * 4]).toBe(expected);
    expect(bitmap.data[(24 * scale * bitmap.width + at) * 4]).toBe(expected);
    for (const neighbor of [at - 1, at + 1]) {
      expect(bitmap.data[(neighbor * bitmap.width + 4 * scale) * 4]).toBe(255);
      expect(bitmap.data[(24 * scale * bitmap.width + neighbor) * 4]).toBe(255);
    }
  }
});

it.each([
  ["2 0 0 .5 0 0", "1 47.5 m 15 47.5 l", 8, 8, 204],
  ["2 0 0 .5 0 0", "4.125 4 m 4.125 60 l", 8, 16, 204],
  ["0 1 -1 0 32 0", "2 8.25 m 28 8.25 l", 24, 16, 255],
  ["-1 0 0 1 32 0", "2 23.75 m 28 23.75 l", 8, 8, 255],
] as const)("matches transformed shape opacity under %s", (matrix, line, x, y, expected) => {
  const page = PdfDocument.create().addPage([32, 32]);
  page.setRawContentStream(`${matrix} cm 0 G .1 w ${line} S`);
  const bitmap = page.renderToBitmap({ scale: 1, thinLineMode: "shape" });
  expect(bitmap.data[(y * bitmap.width + x) * 4]).toBe(expected);
});

// Recorded Poppler 24.02.0 interior samples at 72 dpi. Include the neighboring
// .3 pt stroke that already landed on a black pixel before solid alignment.
it.each(["none", "solid", "shape"] as const)("matches recorded fractional interiors in %s mode", thinLineMode => {
  const page = PdfDocument.create().addPage([128, 96]);
  page.setRawContentStream(`0 G 0 J 0 j
    .1 w 10.1 20.1 m 65.3 20.1 l S
    .3 w 10.1 30.55 m 65.3 30.55 l S
    .1 w 10.1 40.8 m 65.3 40.8 l S
    .1 w 80.1 10.3 m 80.1 60.8 l S
    .3 w 90.55 10.3 m 90.55 60.8 l S
    .3 w 100.8 10.3 m 100.8 60.8 l S
    .3 w 10 65 m 65 83 l S
    1.2 w 110 10 m 110 70 l S`);
  const bitmap = page.renderToBitmap({ scale: 1, thinLineMode });
  expect([bitmap.width, bitmap.height]).toEqual([128, 96]);
  const thin = thinLineMode === "shape" ? 230 : 0;
  const wider = thinLineMode === "shape" ? 179 : 0;
  const samples = [
    { points: [[30, 74], [30, 75], [30, 76], [30, 77]], expected: [255, 255, thin, 255] },
    { points: [[30, 64], [30, 65], [30, 66], [30, 67]], expected: [255, wider, 255, 255] },
    { points: [[30, 53], [30, 54], [30, 55], [30, 56], [30, 57]], expected: [255, 255, thin, 255, 255] },
    { points: [[78, 50], [79, 50], [80, 50], [81, 50], [82, 50]], expected: [255, 255, thin, 255, 255] },
    { points: [[99, 50], [100, 50], [101, 50], [102, 50]], expected: [255, 255, wider, 255] },
    { points: [[89, 50], [90, 50], [91, 50]], expected: [255, wider, 255] },
  ] as const;
  for (const { points, expected } of samples) {
    for (const [column, [x, y]] of points.entries()) {
      const index = (y * bitmap.width + x) * 4;
      const gray = expected[column]!;
      expect(Array.from(bitmap.data.subarray(index, index + 4)), `${x},${y}`)
        .toEqual([gray, gray, gray, 255]);
    }
  }
});
