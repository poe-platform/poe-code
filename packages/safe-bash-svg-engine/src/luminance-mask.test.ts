import { expect, test } from "vitest";
import { decodePng } from "@poe-code/pdf-ast";
import { renderSvgDocument } from "./index.js";

// Recorded librsvg 2.58.0/Cairo RGBA8 values at 96 DPI.
test.each([
  ["red", "luminance", 54],
  ["blue", "luminance", 18],
  ["lime", "luminance", 183],
  ["gray", "luminance", 128],
  ["black", "luminance", 0],
  ["red", "alpha", 255],
  ["blue", "alpha", 255],
] as const)("renders %s %s mask alpha as %i", async (color, type, alpha) => {
  const source = `<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32"><defs><mask mask-type="${type}" id="cut" maskContentUnits="userSpaceOnUse"><rect x="8" y="10" width="8" height="4" fill="${color}"/></mask></defs><g mask="url(#cut)"><rect x="4" y="8" width="16" height="8" fill="red"/><rect x="12" y="12" width="8" height="4" fill="blue"/></g></svg>`;
  const image = decodePng(await renderSvgDocument(source, "png"));
  for (let y = 0; y < 32; y++) for (let x = 0; x < 32; x++) {
    const covered = x >= 8 && x < 16 && y >= 10 && y < 14;
    const blue = x >= 12 && y >= 12;
    const expected = covered && alpha ? [blue ? 0 : 255, 0, blue ? 255 : 0, alpha] : [0, 0, 0, 0];
    expect([...image.data.subarray((y * 32 + x) * 4, (y * 32 + x) * 4 + 4)], `pixel (${x},${y})`).toEqual(expected);
  }
});

test("clip paths retain opaque coverage regardless of their fill color", async () => {
  const source = '<svg width="32" height="32"><defs><clipPath id="cut"><rect x="8" y="10" width="8" height="4" fill="blue"/></clipPath></defs><rect width="32" height="32" fill="red" clip-path="url(#cut)"/></svg>';
  const image = decodePng(await renderSvgDocument(source, "png"));
  const offset = (10 * 32 + 8) * 4;
  expect([...image.data.subarray(offset, offset + 4)]).toEqual([255, 0, 0, 255]);
  expect([...image.data.subarray(offset - 4, offset)]).toEqual([0, 0, 0, 0]);
});
