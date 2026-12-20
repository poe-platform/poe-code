import { expect, test } from "vitest";
import { decodePng } from "@poe-code/pdf-ast";
import { renderSvgDocument } from "./index.js";

test.each([
  ['<rect width="8" height="8" fill="blue" style="FILL:red"/>'],
  ['<style>rect { Fill:red }</style><rect width="8" height="8" fill="blue"/>'],
  ['<path d="M0 4H8" stroke="blue" stroke-width="8" style="Stroke:red"/>'],
  ['<style>path { STROKE:red }</style><path d="M0 4H8" stroke="blue" stroke-width="8"/>'],
])("renders mixed-case CSS paint: %s", async content => {
  const image = decodePng(await renderSvgDocument(`<svg width="8" height="8">${content}</svg>`, "png"));
  const center = (4 * image.width + 4) * 4;
  expect([...image.data.slice(center, center + 4)]).toEqual([255, 0, 0, 255]);
});
