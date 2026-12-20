import { expect, test } from "vitest";
import { decodePng } from "@poe-code/pdf-ast";
import { renderSvgDocument } from "./index.js";

const rect = '<rect width="2" height="2" fill="initial"/>';

test.each([
  ["initial without a parent fill", rect, [0, 0, 0, 255]],
  ["initial overrides a red parent", `<g fill="red">${rect}</g>`, [0, 0, 0, 255]],
  ["initial ignores currentColor", `<g color="red" fill="currentColor">${rect}</g>`, [0, 0, 0, 255]],
  ["inline initial overrides presentation fill", '<g fill="red"><rect width="2" height="2" fill="blue" style="fill:initial"/></g>', [0, 0, 0, 255]],
  ["stylesheet initial overrides presentation fill", '<style>rect { fill:initial }</style><g fill="red"><rect width="2" height="2" fill="blue"/></g>', [0, 0, 0, 255]],
  ["initial accepts case and whitespace", '<rect width="2" height="2" fill=" InItIaL "/>', [0, 0, 0, 255]],
  ["children inherit the reset fill", '<g fill="red"><g fill="initial"><rect width="2" height="2" fill="inherit"/></g></g>', [0, 0, 0, 255]],
  ["inherit preserves the parent fill", '<g fill="red"><rect width="2" height="2" fill="inherit"/></g>', [255, 0, 0, 255]],
])("renders %s", async (_name, content, pixel) => {
  const source = `<svg xmlns="http://www.w3.org/2000/svg" width="4" height="3">${content}</svg>`;
  const image = decodePng(await renderSvgDocument(source, "png", { maxPixels: 12, maxInputBytes: source.length }));
  expect([image.width, image.height]).toEqual([4, 3]);
  // The unparented black control matches Debian librsvg 2.54.7. For a red
  // parent, CSS initial resets to SVG's black default (librsvg inherits red).
  expect([...image.data]).toEqual(Array.from({ length: 12 }, (_, index) =>
    index < 8 && index % 4 < 2 ? pixel : [0, 0, 0, 0]).flat());
});
