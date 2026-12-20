import { expect, test } from "vitest";
import { decodePng } from "@poe-code/pdf-ast";
import { renderSvgDocument } from "./index.js";

// Compact decoded controls recorded with Debian librsvg 2.54.7.
test.each([
  ["rgb(100%,0%,0%)", "rgb(255,0,0)", [255, 0, 0, 255]],
  ["rgb(0%,100%,0%)", "rgb(0,255,0)", [0, 255, 0, 255]],
] as const)("renders %s like its integer control", async (percentage, integer, pixel) => {
  for (const paint of [percentage, integer]) {
    for (const background of [false, true]) {
      const source = `<svg xmlns="http://www.w3.org/2000/svg" width="4" height="3"><rect width="2" height="2" fill="${background ? "blue" : paint}"/></svg>`;
      const image = decodePng(await renderSvgDocument(source, "png", {
        ...(background ? { backgroundColor: paint } : {}),
        maxNodes: 2, maxInputBytes: source.length, maxPixels: 12,
      }));
      expect([image.width, image.height]).toEqual([4, 3]);
      const expected = Array.from({ length: 12 }, (_, index) => index < 8 && index % 4 < 2
        ? background ? [0, 0, 255, 255] : pixel
        : background ? pixel : [0, 0, 0, 0]).flat();
      expect([...image.data], `${paint}, background=${background}`).toEqual(expected);
    }
  }
});

test.each([
  ["rgb(50%,25%,0%)", [128, 64, 0, 255]],
  ["rgb(-10%,120%,0%)", [0, 255, 0, 255]],
  ["rgba(100%,0%,0%,0.5)", [255, 0, 0, 128]],
  ["rgba(100%,0%,0%,2)", [255, 0, 0, 255]],
] as const)("scales and clamps %s while preserving alpha", async (paint, pixel) => {
  const image = decodePng(await renderSvgDocument(`<svg width="2" height="2"><rect width="2" height="2" fill="${paint}"/></svg>`, "png"));
  expect([...image.data]).toEqual(Array.from({ length: 4 }, () => pixel).flat());
});

test.each([
  "rgb(100%,0,0%)", "rgb(255,0%,0)", "rgb(1..2%,0%,0%)",
  "rgb(100%%,0%,0%)", "rgb(100%junk,0%,0%)", "rgb(100%,,0%)",
])("discards malformed percentage paint but rejects background %s", async paint => {
  const source = `<svg width="4" height="3"><rect width="2" height="2" fill="${paint}"/></svg>`;
  const image = decodePng(await renderSvgDocument(source, "png"));
  expect([...image.data]).toEqual(Array.from({ length: 12 }, (_, index) => index < 8 && index % 4 < 2
    ? [0, 0, 0, 255] : [0, 0, 0, 0]).flat());
  await expect(renderSvgDocument('<svg width="4" height="3"/>', "png", { backgroundColor: paint })).rejects.toThrow();
});
