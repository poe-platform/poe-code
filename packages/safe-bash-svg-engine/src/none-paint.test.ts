import { expect, test } from "vitest";
import { decodePng } from "@poe-code/pdf-ast";
import { renderSvgDocument } from "./index.js";

// Compact decoded RGBA controls from Debian librsvg 2.54.7.
const transparent = "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA";
const black = "AAAA/wAAAP8AAAAAAAAAAAAAAP8AAAD/AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA";

test.each([false, true])("renders no-paint keywords without case sensitivity (artwork=%s)", async artwork => {
  for (const fill of ["None", "NONE", "none", "black"]) {
    const source = `<svg xmlns="http://www.w3.org/2000/svg" width="4" height="3"><rect width="2" height="2" fill="${fill}"${artwork ? ' opacity="1"' : ""}/></svg>`;
    const image = decodePng(await renderSvgDocument(source, "png", {
      maxNodes: 2, maxPixels: 12, maxInputBytes: source.length,
    }));
    expect([image.width, image.height]).toEqual([4, 3]);
    expect(Buffer.from(image.data).toString("base64"), fill).toBe(fill === "black" ? black : transparent);
  }
});

test("preserves case-sensitive paint references containing the no-paint keyword", async () => {
  const source = '<svg width="4" height="3"><defs><linearGradient id="None"><stop stop-color="black"/></linearGradient><linearGradient id="none"><stop stop-color="red"/></linearGradient></defs><rect width="2" height="2" fill="url(#None)"/></svg>';
  const image = decodePng(await renderSvgDocument(source, "png"));
  expect(Buffer.from(image.data).toString("base64")).toBe(black);
});
