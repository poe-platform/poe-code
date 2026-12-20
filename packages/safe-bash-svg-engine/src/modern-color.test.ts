import { expect, test } from "vitest";
import { decodePng, PdfDocument, renderDisplayListToPng } from "@poe-code/pdf-ast";
import { renderSvgDocument } from "./index.js";

// Compact RGBA controls recorded with Debian librsvg 2.54.7.
const colors = [
  ["rgb(255 0 0)", [255, 0, 0, 255]],
  ["rgba(255 0 0 / 50%)", [255, 0, 0, 128]],
  ["rgb(0 255 0 / 100%)", [0, 255, 0, 255]],
  ["rgb(255,0,0)", [255, 0, 0, 255]],
  ["rgba(255,0,0,1)", [255, 0, 0, 255]],
  ["rgba(255,0,0,0.5)", [255, 0, 0, 128]],
  ["rgba(255,0,0,0.25)", [255, 0, 0, 64]],
  ["hsla(240,100%,50%,0.5)", [0, 0, 255, 128]],
  ["#ff000080", [255, 0, 0, 128]],
  ["#ff000040", [255, 0, 0, 64]],
  ["#ff00007f", [255, 0, 0, 127]],
  ["#0000ff80", [0, 0, 255, 128]],
  ["#f008", [255, 0, 0, 136]],
] as const;

test.each([false, true])("renders CSS paint and backgrounds with rounded alpha (artwork=%s)", async artwork => {
  for (const [color, pixel] of colors) for (const background of [false, true]) {
    const source = `<svg xmlns="http://www.w3.org/2000/svg" width="4" height="3"><rect width="2" height="2" fill="${background ? "blue" : color}"${artwork ? ' opacity="1"' : ""}/></svg>`;
    const image = decodePng(await renderSvgDocument(source, "png", {
      ...(background ? { backgroundColor: color } : {}), maxNodes: 2, maxPixels: 12, maxInputBytes: source.length,
    }));
    expect([image.width, image.height]).toEqual([4, 3]);
    const expected = Array.from({ length: 12 }, (_, index) => index < 8 && index % 4 < 2
      ? background ? [0, 0, 255, 255] : pixel
      : background ? pixel : [0, 0, 0, 0]).flat();
    expect([...image.data], `${color}, background=${background}`).toEqual(expected);
  }
});

test.each([false, true])("supports RGB units, whitespace and alpha clamping (artwork=%s)", async artwork => {
  for (const [color, pixel] of [
    ["RGB(100% 0 0% / .5)", [255, 0, 0, 128]],
    ["rgb(50% 25% 0%)", [128, 64, 0, 255]],
    ["rgba(255\t0\n0)", [255, 0, 0, 255]],
    ["rgb(300 -10 0 / 2)", [255, 0, 0, 255]],
    ["rgba(255 0 0 / -10%)", [0, 0, 0, 0]],
  ] as const) {
    const image = decodePng(await renderSvgDocument(`<svg width="2" height="2"><rect width="2" height="2" fill="${color}"${artwork ? ' opacity="1"' : ""}/></svg>`, "png"));
    expect([...image.data], color).toEqual(Array.from({ length: 4 }, () => pixel).flat());
  }
});

test("retains modern RGB fill and stroke alpha in vector PDF", async () => {
  const source = '<svg width="8" height="4" color="rgb(255 0 0 / 50%)"><rect width="4" height="4" fill="currentColor"/><path d="M6 0V4" fill="none" stroke="rgb(0 255 0 / .5)" stroke-width="4"/></svg>';
  const page = PdfDocument.load(await renderSvgDocument(source, "pdf")).getPage(0);
  const image = decodePng(renderDisplayListToPng(page.evaluateDisplayList(), { scale: 4 / 3, transparent: true }));
  expect([...image.data.slice(0, 4)]).toEqual([255, 0, 0, 128]);
  expect([...image.data.slice(24, 28)]).toEqual([0, 255, 0, 128]);
});

test("normalizes computed paint and gradient stops without rewriting paint references", async () => {
  const source = '<svg width="4" height="4"><style>stop { stop-color: rgb(0 255 0 / 100%); }</style><defs><linearGradient id="Green"><stop/></linearGradient></defs><rect width="2" height="4" fill="url(#Green)"/><rect x="2" width="2" height="4" style="fill: rgba(255 0 0 / 50%)"/><text y="4" visibility="hidden">rgb(255 0 0)</text></svg>';
  const image = decodePng(await renderSvgDocument(source, "png"));
  expect([...image.data.slice(0, 4)]).toEqual([0, 255, 0, 255]);
  expect([...image.data.slice(8, 12)]).toEqual([255, 0, 0, 128]);
});
