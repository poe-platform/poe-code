import * as cubic from "./cubic.js";
import { expect, it, vi } from "vitest";
import { renderDisplayListWindowSteps, renderOperationStreamWindow } from "./raster.js";
import { PdfDocument } from "../document.js";

it.each([1, 1200 / 792, 2])("retains zero-height filled underlines at scale %s", scale => {
  const page = PdfDocument.create().addPage([612, 792]);
  for (const rule of ["f", "f*"]) for (const offset of [0, .05, .125, .5, .95]) {
    const y = 518.06 + offset;
    page.setRawContentStream(`0 g 206.192 ${y} m 283.238 ${y} l h ${rule}`);
    const bitmap = page.renderToBitmap({ scale });
    const index = (Math.floor((792 - y) * scale) * bitmap.width + Math.floor(240 * scale)) * 4;
    // Native Poppler gives an axis-aligned degenerate fill 1/8 coverage.
    expect(bitmap.data[index]).toBe(223);
    expect(bitmap.data[index - bitmap.width * 4]).toBe(255);
    expect(bitmap.data[index + bitmap.width * 4]).toBe(255);
  }
});

it.each(["", "8 8 m", "8 8 m h", "8 8 m 8 8 l h", "8 8 0 0 re"])("does not paint an empty fill: %s", path => {
  const page = PdfDocument.create().addPage([16, 16]);
  page.setRawContentStream(`0 g ${path} f`);
  expect(page.renderToBitmap({ scale: 1 }).data.every(value => value === 255)).toBe(true);
});

it("keeps zero-area clips empty", () => {
  const page = PdfDocument.create().addPage([16, 16]);
  page.setRawContentStream("2 8 m 14 8 l h W n 0 g 0 0 16 16 re f");
  expect(page.renderToBitmap({ scale: 1 }).data.every(value => value === 255)).toBe(true);
});

it("unions degenerate subpaths with ordinary fills without changing holes or rectangles", () => {
  const page = PdfDocument.create().addPage([32, 32]);
  for (const rule of ["f", "f*"]) {
    page.setRawContentStream(`0 g 4 4 24 24 re 8 8 16 16 re ${rule}`);
    const control = page.renderToBitmap({ scale: 1 });
    page.setRawContentStream(`0 g 4 4 24 24 re 8 8 16 16 re 5 6 m 27 6 l h ${rule}`);
    expect(page.renderToBitmap({ scale: 1 }).data).toEqual(control.data);
  }
});

it("preserves transformed fill color, alpha, and clipping", () => {
  const page = PdfDocument.create().addPage([32, 32]);
  page.setRawContentStream("0 1 -2 0 30 0 cm 1 0 0 rg 4 8 m 28 8 l h f");
  const display = page.evaluateDisplayList();
  const path = display.operations!.find(op => op.kind === "path")!;
  if (path.kind !== "path") throw new Error("Expected a path");
  const painted = { ...display, operations: [{ ...path, value: { ...path.value, fillAlpha: .5, clipRect: [0, 8, 32, 24] as const } }] };
  const steps = renderDisplayListWindowSteps(painted, { x: 0, y: 0, width: 32, height: 32 }, { scale: 1 });
  let step = steps.next();
  while (!step.done) step = steps.next();
  const bitmap = step.value;
  const pixel = (x: number, y: number) => Array.from(bitmap.data.slice((y * 32 + x) * 4, (y * 32 + x) * 4 + 4));
  expect(pixel(14, 16)).toEqual([255, 239, 239, 255]);
  expect(pixel(14, 4)).toEqual([255, 255, 255, 255]);
  expect(pixel(13, 16)).toEqual([255, 255, 255, 255]);
});

it("keeps compound fills identical in synchronous and asynchronous windows", async () => {
  const page = PdfDocument.create().addPage([64, 64]);
  page.setRawContentStream(`0 0 1 rg ${Array.from({ length: 140 }, (_, i) => `4 ${8 + i / 10} m 60 ${8 + i / 10} l h`).join(" ")} f*`);
  const display = page.evaluateDisplayList();
  const window = { x: 10, y: 32, width: 32, height: 32 }, options = { scale: 1 };
  const steps = renderDisplayListWindowSteps(display, window, options);
  let step = steps.next();
  while (!step.done) step = steps.next();
  const streamed = await renderOperationStreamWindow(display, async function* () { yield* display.operations!; }, window, options);
  expect(streamed.data).toEqual(step.value.data);
  expect(streamed.data.some(value => value === 223)).toBe(true);
});

it("subdivides curves once for both ordinary and collapsed fill coverage", () => {
  const page = PdfDocument.create().addPage([32, 32]);
  page.setRawContentStream("0 g 2 2 m 2 10 l 10 10 l 14 14 18 8 24 2 c h 3 27 m 9 27 15 27 21 27 c h f");
  const flatten = vi.spyOn(cubic.CubicPoints.prototype, "reset");
  try {
    const bitmap = page.renderToBitmap({ scale: 1 });
    // The following subpath still needs collapsed coverage after the ordinary curve.
    expect(bitmap.data[(5 * 32 + 12) * 4]).toBe(223);
    expect(bitmap.data[(4 * 32 + 12) * 4]).toBe(255);
    expect(flatten).toHaveBeenCalledTimes(2);
  } finally { flatten.mockRestore(); }
});

it("streams fill edges without resuming a nested generator for every edge", () => {
  const page = PdfDocument.create().addPage([32, 32]);
  page.setRawContentStream(`0 g 8 8 m ${Array.from({ length: 100 }, (_, i) => `${8 + i / 10} 8 l`).join(" ")} h f`);
  const display = page.evaluateDisplayList();
  const prototype = Object.getPrototypeOf(Object.getPrototypeOf((function* () {})())) as Generator;
  const next = prototype.next; let resumes = 0;
  prototype.next = function (...args) { resumes++; return next.apply(this, args); };
  let step;
  try {
    const steps = renderDisplayListWindowSteps(display, { x: 0, y: 0, width: 32, height: 32 }, { scale: 1 });
    step = steps.next();
    while (!step.done) step = steps.next();
  } finally { prototype.next = next; }
  expect(step.value.data[(24 * 32 + 12) * 4]).toBe(223);
  expect(resumes).toBeLessThan(350);
});
