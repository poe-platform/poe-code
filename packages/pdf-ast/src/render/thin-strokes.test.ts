import { expect, it } from "vitest";
import { PdfDocument } from "../document.js";
import { renderDisplayListWindowSteps } from "./raster.js";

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

it("adjusts transformed strokes consistently across raster windows and preserves clipping", () => {
  const page = PdfDocument.create().addPage([32, 32]);
  page.setRawContentStream("4 0 20 32 re W n 2 0 0 0.5 0 0 cm 0 G .1 w 1 47.5 m 15 47.5 l S");
  const display = page.evaluateDisplayList();
  const work = renderDisplayListWindowSteps(display, { x: 3, y: 7, width: 23, height: 3 }, { scale: 1, thinLineMode: "none" });
  let step = work.next();
  while (!step.done) step = work.next();
  const image = step.value;
  for (let x = 0; x < image.width; x++) {
    expect(image.data[(image.width + x) * 4]).toBe(x >= 1 && x < 21 ? 0 : 255);
  }
});
