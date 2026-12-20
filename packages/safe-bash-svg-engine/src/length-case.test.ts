import { expect, test } from "vitest";
import { decodePng } from "@poe-code/pdf-ast";
import { renderSvgDocument, type SvgRenderOptions } from "./index.js";
import { svgLayout, svgLength } from "./layout.js";

const source = '<svg xmlns="http://www.w3.org/2000/svg" width="12" height="8"><rect width="12" height="8" fill="red"/></svg>';
// Debian librsvg 2.54.7: each physical length below renders this same 12 x 8 PNG.
const reference = decodePng(Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAwAAAAICAIAAABChommAAAABmJLR0QA/wD/AP+gvaeTAAAAE0lEQVQYlWP8z0AYMBGhZpgrAgAwUAEP9G+RIQAAAABJRU5ErkJggg==", "base64"));

test.each(["12px", "9pt", "0.75pc", "0.125in", "0.3175cm", "3.175mm"])("renders case-insensitive width %s", async length => {
  const unit = length.slice(-2);
  for (const suffix of [unit, unit.toUpperCase(), unit[0]!.toUpperCase() + unit[1], unit[0] + unit[1]!.toUpperCase()]) {
    const image = decodePng(await renderSvgDocument(source, "png", { width: length.slice(0, -2) + suffix }));
    expect([image.width, image.height]).toEqual([reference.width, reference.height]);
    expect(image.data).toEqual(reference.data);
  }
});

test.each(["px", "PX", "Px"])("applies %s to height, page dimensions and offsets", async unit => {
  const image = decodePng(await renderSvgDocument(source, "png", {
    height: `8${unit}`, pageWidth: `12${unit}`, pageHeight: `8${unit}`, left: `2${unit}`, top: `1${unit}`
  }));
  expect([image.width, image.height]).toEqual([12, 8]);
  expect([...image.data]).toEqual(Array.from({ length: 96 }, (_, i) =>
    i % 12 >= 2 && i >= 12 ? [255, 0, 0, 255] : [0, 0, 0, 0]
  ).flat());
});

test("preserves numeric notation and per-axis DPI conversion", () => {
  expect(svgLayout(12, 8, { width: "1.25e-1IN", height: "+.125iN", left: "-9Pt", top: "-0.75PC", dpiX: 192, dpiY: 144 }))
    .toMatchObject({ width: 24, height: 18, left: -24, top: -18 });
  expect(svgLength("25%", 0, 96, 80)).toBe(20);
});

test.each<SvgRenderOptions>([{ width: "12QQ" }, { height: "8qQ" }, { left: "2qq" }, { top: "1pſ" }, { width: "1ePX" }])("rejects invalid length %j", async options => {
  await expect(renderSvgDocument(source, "png", options)).rejects.toThrow("Unsupported SVG length");
});
