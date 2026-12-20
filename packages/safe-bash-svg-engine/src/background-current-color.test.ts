import { expect, test } from "vitest";
import { decodePng } from "@poe-code/pdf-ast";
import { renderSvgDocument } from "./index.js";

// Decoded RGBA recorded from Debian librsvg 2.54.7: a 2x2 blue rectangle
// on a 4x3 transparent page for all three currentColor spellings.
const reference = [
  0, 0, 255, 255, 0, 0, 255, 255, 0, 0, 0, 0, 0, 0, 0, 0,
  0, 0, 255, 255, 0, 0, 255, 255, 0, 0, 0, 0, 0, 0, 0, 0,
  0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0,
];

test.each([false, true])("leaves currentColor page backgrounds transparent (artwork=%s)", async artwork => {
  for (const backgroundColor of ["currentColor", "currentcolor", "CurrentColor"]) {
    for (const paint of ['fill="blue"', 'color="blue" fill="currentColor"']) {
      const source = `<svg xmlns="http://www.w3.org/2000/svg" width="4" height="3" color="red"><rect width="2" height="2" ${paint}${artwork ? ' opacity="1"' : ""}/></svg>`;
      const image = decodePng(await renderSvgDocument(source, "png", {
        backgroundColor, maxNodes: 2, maxInputBytes: source.length, maxPixels: 12,
      }));
      expect([image.width, image.height]).toEqual([4, 3]);
      expect([...image.data], `${backgroundColor}, ${paint}`).toEqual(reference);
    }
  }
});
