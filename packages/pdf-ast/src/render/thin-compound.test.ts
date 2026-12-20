import { expect, it } from "vitest";
import { PdfDocument } from "../document.js";
import { renderDisplayListWindowSteps, renderOperationStreamWindow } from "./raster.js";

// Page 16, content object 51 of openpreserve/format-corpus wp592.pdf,
// revision 366f068cec399d0cdfd61fa473de3ab6dc858098. Keep the complete
// grid, border and ticks together: its outline exceeds the small-edge cache.
const chart = `1 J 1 j 0.06 w
373.14 524.94 m
553.32 524.94 l
373.14 535.44 m
553.32 535.44 l
373.14 557.04 m
553.32 557.04 l
373.14 567.6 m
553.32 567.6 l
373.14 578.7 m
553.32 578.7 l
373.14 589.2 m
553.32 589.2 l
373.14 600.3 m
553.32 600.3 l
373.14 610.8 m
553.32 610.8 l
373.14 621.36 m
553.32 621.36 l
373.14 632.46 m
553.32 632.46 l
373.14 642.96 m
553.32 642.96 l
373.14 642.96 m
553.32 642.96 l
553.32 524.94 l
373.14 524.94 l
373.14 642.96 l
373.14 524.94 l
371.4 524.94 m
373.14 524.94 l
371.4 535.44 m
373.14 535.44 l
371.4 546.54 m
373.14 546.54 l
371.4 557.04 m
373.14 557.04 l
371.4 567.6 m
373.14 567.6 l
371.4 578.7 m
373.14 578.7 l
371.4 589.2 m
373.14 589.2 l
371.4 600.3 m
373.14 600.3 l
371.4 610.8 m
373.14 610.8 l
371.4 621.36 m
373.14 621.36 l
371.4 632.46 m
373.14 632.46 l
371.4 642.96 m
373.14 642.96 l
373.14 546.54 m
553.32 546.54 l
373.14 544.8 m
373.14 546.54 l
391.32 544.8 m
391.32 546.54 l
409.44 544.8 m
409.44 546.54 l
426.96 544.8 m
426.96 546.54 l
445.14 544.8 m
445.14 546.54 l
463.26 544.8 m
463.26 546.54 l
481.38 544.8 m
481.38 546.54 l
499.5 544.8 m
499.5 546.54 l
517.08 544.8 m
517.08 546.54 l
535.2 544.8 m
535.2 546.54 l
553.32 544.8 m
553.32 546.54 l`;

it.each([1, 2])("retains the compound chart and split-control coverage at %sx", scale => {
  const page = PdfDocument.create().addPage([612, 792]);
  page.setRawContentStream(`0 G ${chart} S`);
  const compound = page.renderToBitmap({ scale, thinLineMode: "none" });
  const lines = chart.split("\n");
  // Split only the eleven independent grid lines, preserving the joined border.
  page.setRawContentStream(`0 G ${lines.map((line, i) => i >= 2 && i <= 22 && i % 2 === 0 ? `${line} S` : line).join("\n")} S`);
  const split = page.renderToBitmap({ scale, thinLineMode: "none" });
  for (const y of [524.94, 535.44, 557.04, 567.6, 578.7, 589.2, 600.3, 610.8, 621.36, 632.46, 642.96]) {
    const row = Math.round((792 - y - .03) * scale);
    for (let x = 375 * scale; x < 551 * scale; x++) {
      const index = (row * compound.width + x) * 4;
      expect(compound.data[index], `${x}, ${y}`).toBe(0);
      expect(split.data[index]).toBe(0);
    }
  }
  // Separate paint operations composite the antialiased caps twice at the
  // right border's corners. Every other pixel must remain identical.
  const right = Math.floor(553.32 * scale);
  const corners = [Math.round((792 - 524.94 - .03) * scale), Math.round((792 - 642.96 - .03) * scale)];
  for (let index = 0; index < compound.data.length; index += 4) {
    if (index / 4 % compound.width === right && corners.includes(Math.floor(index / 4 / compound.width))) continue;
    if (compound.data[index] !== split.data[index]) throw new Error(`Split grid differs at pixel ${index / 4}`);
  }
});

it.each([1, 1.5, 2])("keeps fractional compound strokes independent of the edge cache at %sx", scale => {
  const page = PdfDocument.create().addPage([96, 96]);
  const lines = Array.from({ length: 40 }, (_, i) => `4 ${5.05 + i * 2} m 90 ${5.05 + i * 2} l`);
  for (const mode of ["none", "solid"] as const) {
    page.setRawContentStream(`0 G .06 w 1 J 1 j ${lines.join(" ")} S`);
    const compound = page.renderToBitmap({ scale, thinLineMode: mode });
    page.setRawContentStream(`0 G .06 w 1 J 1 j ${lines.join(" S ")} S`);
    const split = page.renderToBitmap({ scale, thinLineMode: mode });
    expect(compound.data.every((value, index) => value === split.data[index])).toBe(true);
  }
});

it.each(["none", "solid", "shape"] as const)("cancels while matching a large compound stroke in %s mode", async mode => {
  const page = PdfDocument.create().addPage([16, 16]);
  page.setRawContentStream(`0 G .06 w ${"0 0 16 16 re ".repeat(4096)} S`);
  const display = page.evaluateDisplayList();
  const controller = new AbortController(), reason = new Error("cancel thin stroke");
  let closed = false;
  const operations = async function* () {
    try { yield* display.operations!; } finally { closed = true; }
  };
  const timer = setTimeout(() => controller.abort(reason), 0);
  try {
    await expect(renderOperationStreamWindow(display, operations, { x: 0, y: 1, width: 1, height: 8 },
      { scale: 1, thinLineMode: mode, signal: controller.signal })).rejects.toBe(reason);
    expect(closed).toBe(true);
  } finally { clearTimeout(timer); }
});

it.each([1, 2])("matches shape-mode compound and isolated chart strokes at %sx", scale => {
  const page = PdfDocument.create().addPage([612, 792]);
  page.setRawContentStream(`0 G ${chart} S`);
  const compound = page.renderToBitmap({ scale, thinLineMode: "shape" });
  const lines = chart.split("\n");
  page.setRawContentStream(`0 G ${lines.map((line, i) => i >= 2 && i <= 22 && i % 2 === 0 ? `${line} S` : line).join("\n")} S`);
  const split = page.renderToBitmap({ scale, thinLineMode: "shape" });
  for (const y of [535.44, 557.04, 567.6, 578.7, 589.2, 600.3, 610.8, 621.36, 632.46]) {
    const row = Math.round((792 - y - .03) * scale);
    const index = (row * compound.width + 400 * scale) * 4;
    expect(compound.data[index]).toBe(0);
    expect(split.data[index]).toBe(255 - Math.floor(.06 * scale * 255));
    expect(split.data[index - split.width * 4]).toBe(255);
    expect(split.data[index + split.width * 4]).toBe(255);
  }
});

it.each([1, 2])("keeps streamed shape windows identical to synchronous rendering at %sx", async scale => {
  const page = PdfDocument.create().addPage([612, 792]);
  for (const content of [chart, "1 J .06 w 373.14 600.3 m 553.32 600.3 l"]) {
    page.setRawContentStream(`0 G ${content} S`);
    const display = page.evaluateDisplayList();
    const window = { x: 395 * scale, y: 188 * scale, width: 10 * scale, height: 10 * scale };
    const options = { scale, thinLineMode: "shape" as const };
    const steps = renderDisplayListWindowSteps(display, window, options);
    let step = steps.next();
    while (!step.done) step = steps.next();
    const streamed = await renderOperationStreamWindow(display, async function* () { yield* display.operations!; }, window, options);
    expect(streamed.data).toEqual(step.value.data);
    const row = Math.round((792 - 600.3 - .03) * scale) - window.y;
    expect(streamed.data[(row * streamed.width + 5 * scale) * 4]).toBe(content === chart ? 0 : 255 - Math.floor(.06 * scale * 255));
  }
});
