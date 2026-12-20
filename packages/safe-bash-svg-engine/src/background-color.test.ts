import { expect, test } from "vitest";
import { decodePng } from "@poe-code/pdf-ast";
import { renderSvgDocument } from "./index.js";

const drawing = (artwork: boolean) => `<svg xmlns="http://www.w3.org/2000/svg" width="4" height="3"><rect width="2" height="2" fill="blue"${artwork ? ' opacity="1"' : ""}/></svg>`;

// Debian librsvg 2.54.7 rejects these CLI backgrounds, including uppercase NONE.
test.each([false, true])("rejects invalid backgrounds before rendering (artwork=%s)", async artwork => {
  for (const backgroundColor of ["NONE", "invalid", "#12", "rgb(255,0)", "rgba(1,2,3,4,5)", "inherit", "initial", "url(#missing)", "fff", "rgb(1..2,0,0)", "red blue"]) {
    await expect(renderSvgDocument(drawing(artwork), "png", { backgroundColor }), backgroundColor)
      .rejects.toThrow("Invalid SVG background color");
  }
});

test.each([false, true])("preserves decoded RGBA background controls (artwork=%s)", async artwork => {
  for (const [backgroundColor, pixel] of [
    ["none", [0, 0, 0, 0]],
    ["None", [0, 0, 0, 0]],
    ["transparent", [0, 0, 0, 0]],
    ["white", [255, 255, 255, 255]],
    ["#ff000080", [255, 0, 0, 128]],
    ["rgba(255,0,0,1)", [255, 0, 0, 255]],
  ] as const) {
    const image = decodePng(await renderSvgDocument(drawing(artwork), "png", { backgroundColor }));
    expect([image.width, image.height]).toEqual([4, 3]);
    const expected = Array.from({ length: 12 }, (_, index) => index < 8 && index % 4 < 2 ? [0, 0, 255, 255] : pixel).flat();
    expect([...image.data], backgroundColor).toEqual(expected);
  }
});

test("keeps SVG paint inheritance and references separate from background colors", async () => {
  const source = '<svg width="4" height="3" fill="blue"><defs><linearGradient id="paint"><stop stop-color="blue"/></linearGradient></defs><rect width="2" height="2" fill="inherit"/><rect x="2" width="2" height="2" fill="url(#paint)"/></svg>';
  const image = decodePng(await renderSvgDocument(source, "png", { backgroundColor: "None" }));
  expect([...image.data]).toEqual([...Array.from({ length: 8 }, () => [0, 0, 255, 255]).flat(), ...Array(16).fill(0)]);
});
