import image from "@poe-code/image-ast";
import { parseXml } from "@poe-code/xml-ast";
import { expect, test } from "vitest";
import { renderGraph, settings } from "./index.js";

const cases = ["dot", "neato"].flatMap(layout =>
  [0.5, 1, 2].flatMap(size =>
    [72, 96, 144, 192].flatMap(dpi =>
      ["dpi", "resolution"].map(attribute => ({ layout, size, dpi, attribute }))
    )
  )
);

test.each(cases)("$layout renders $size inches at $attribute=$dpi within the final pixel budget", async ({ layout, size, dpi, attribute }) => {
  const source = `digraph { size="${size},${size}!"; ${attribute}=${dpi}; a -> b }`;
  const bytes = await renderGraph(source, "png", layout, {}, settings({}));
  const { width, height } = await image(bytes).metadata();
  expect(Math.max(width, height)).toBe(size * dpi);
  expect(await renderGraph(source, "png", layout, {}, settings({ limits: { maxPixels: width * height } }))).toEqual(bytes);
  await expect(renderGraph(source, "png", layout, {}, settings({ limits: { maxPixels: width * height - 1 } })))
    .rejects.toThrow("pixel limit");
});

test.each(["jpeg", "jpg", "webp"])("%s uses the same physical size and pixel admission", async format => {
  const source = 'digraph { size="0.5,0.5!"; dpi=72; a -> b }';
  const bytes = await renderGraph(source, format, "dot", {}, settings({ limits: { maxPixels: 16 * 36 } }));
  expect(await image(bytes).metadata()).toMatchObject({ format: format === "jpg" ? "jpeg" : format, width: 16, height: 36 });
  await expect(renderGraph(source, format, "dot", {}, settings({ limits: { maxPixels: 16 * 36 - 1 } })))
    .rejects.toThrow("pixel limit");
});

test.each(["dot", "neato"])("%s preserves SVG points, viewBox, aspect, plain coordinates and non-enlarging size", async layout => {
  const source = 'digraph { a -> b }';
  const svg = parseXml(new TextDecoder().decode(await renderGraph(source, "svg", layout, {}, settings({}))));
  const scaled = parseXml(new TextDecoder().decode(await renderGraph(source, "svg", layout, { graph: { dpi: "192" } }, settings({}))));
  const attrs = Object.fromEntries(svg.attributes.map(attr => [attr.name, attr.value]));
  const high = Object.fromEntries(scaled.attributes.map(attr => [attr.name, attr.value]));
  expect(high.viewBox).toBe(attrs.viewBox);
  for (const dimension of ["width", "height"]) {
    expect(attrs[dimension]!.endsWith("pt")).toBe(true);
    expect(high[dimension]!.endsWith("pt")).toBe(true);
    expect(Number(high[dimension]!.slice(0, -2))).toBeCloseTo(Number(attrs[dimension]!.slice(0, -2)) * 2, 2);
  }
  const raster = await renderGraph(source, "png", layout, {}, settings({}));
  const { width, height } = await image(raster).metadata();
  expect(width).toBe(Math.round(Number(attrs.width!.slice(0, -2)) * 96 / 72));
  expect(height).toBe(Math.round(Number(attrs.height!.slice(0, -2)) * 96 / 72));
  expect(await renderGraph(source, "png", layout, { graph: { size: "20,20" } }, settings({}))).toEqual(raster);
  expect(await renderGraph(source, "plain", layout, { graph: { dpi: "192" } }, settings({})))
    .toEqual(await renderGraph(source, "plain", layout, {}, settings({})));
});

test.each(["0.0001", "0.505204"])("pixel admission follows serialized SVG rounding for size %s", async size => {
  const source = `digraph { size="${size},${size}!"; a -> b }`;
  const bytes = await renderGraph(source, "png", "dot", {}, settings({}));
  const { width, height } = await image(bytes).metadata();
  expect(await renderGraph(source, "png", "dot", {}, settings({ limits: { maxPixels: width * height } }))).toEqual(bytes);
  await expect(renderGraph(source, "png", "dot", {}, settings({ limits: { maxPixels: width * height - 1 } })))
    .rejects.toThrow("pixel limit");
});
