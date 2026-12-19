import { expect, test } from "vitest";
import { parseXml, type XmlElement } from "@poe-code/xml-ast";
import { renderGraph, settings } from "./index.js";

const source = 'digraph Places { a->b[edgeURL="/road",edgetooltip="Route",edgetarget="win"] }';
const render = async (input: string, format: string, noLayout = 0) =>
  new TextDecoder().decode(
    await renderGraph(input, format, "neato", {}, settings({}), undefined, false, noLayout)
  );
const regions = (output: string) => output.split("\n").filter((line) => line.includes("/road"));
const coordinates = (line: string): number[][] => {
  const values =
    line.startsWith("poly ") || line.startsWith("rect ")
      ? line
          .split(" ")
          .slice(2)
          .flatMap((point) => point.split(",").map(Number))
      : line.split('coords="')[1]!.split('"')[0]!.split(",").map(Number);
  return Array.from({ length: values.length / 2 }, (_, i) => values.slice(2 * i, 2 * i + 2));
};
function contains(points: number[][], x: number, y: number): boolean {
  let inside = false;
  for (let i = 0, j = points.length - 1; i < points.length; j = i++) {
    const [xi, yi] = points[i]!,
      [xj, yj] = points[j]!;
    if (yi! > y !== yj! > y && x < ((xj! - xi!) * (y - yi!)) / (yj! - yi!) + xi!) inside = !inside;
  }
  return inside;
}
function paths(element: XmlElement): string[] {
  return element.name === "path"
    ? [element.attributes.find((a) => a.name === "d")!.value]
    : element.children.flatMap(paths);
}

// Graphviz 16.1.3 / @viz-js/viz 3.32.0 edgepoly records use poly /road,
// with Route and win preserved in client maps. Layout coordinates may differ.
test.each(["cmap", "cmapx", "imap"])("%s follows the linked edge", async (format) => {
  const output = regions(await render(source, format));
  expect(output.length).toBeGreaterThan(0);
  for (const region of output) {
    expect(region).toContain(format === "imap" ? "poly /road " : 'shape="poly"');
    if (format !== "imap") {
      expect(region).toContain('title="Route"');
      expect(region).toContain('target="win"');
    }
    expect(coordinates(region)).toHaveLength(4);
  }
});

test("diagonal hit regions exclude off-path bounding-box corners", async () => {
  const input =
    'digraph { dpi=72; splines=line; a[pos="0,0!"]; b[pos="200,200!"]; a->b[edgeURL="/road"] }';
  const [region] = regions(await render(input, "cmapx", 2)).map(coordinates);
  expect(region).toHaveLength(4);
  const xs = region!.map((point) => point[0]!),
    ys = region!.map((point) => point[1]!);
  const left = Math.min(...xs),
    right = Math.max(...xs),
    top = Math.min(...ys),
    bottom = Math.max(...ys);
  expect(contains(region!, (left + right) / 2, (top + bottom) / 2)).toBe(true);
  expect(contains(region!, left + 5, top + 5)).toBe(false);
  expect(contains(region!, right - 5, bottom - 5)).toBe(false);
});

test("retained curves follow the visible cubic, with no bridge between subpaths", async () => {
  const input =
    'digraph { dpi=72; a[pos="0,0!"]; b[pos="200,0!"]; a->b[edgeURL="/road",pos="0,0 0,120 120,120 120,0; 180,0 180,-40 200,-40 200,0"] }';
  const polygons = regions(await render(input, "cmapx", 2)).map(coordinates);
  expect(polygons.length).toBeGreaterThan(2);
  const path = paths(parseXml(await render(input, "svg", 2)))[0]!;
  const [start, firstCurve] = path.slice(1).split("C");
  const [x, y] = start!.split(",").map(Number);
  expect(firstCurve).toBeDefined();
  const hit = (dx: number, dy: number) =>
    polygons.some((polygon) => contains(polygon, x! + dx, y! + dy));
  expect(hit(60, -90)).toBe(true); // Cubic midpoint, not the control polygon.
  expect(hit(0, -100)).toBe(false);
  expect(hit(60, 0)).toBe(false); // Endpoint chord is not visible.
  expect(hit(150, 0)).toBe(false); // Separate M subpaths must not be connected.
  for (const polygon of polygons) expect(polygon).toHaveLength(4);
});

test.each(["cmapx_np", "imap_np", "ismap"])("%s keeps edge rectangles", async (format) => {
  const output = regions(await render(source, format));
  expect(output.length).toBeGreaterThan(0);
  for (const region of output) {
    expect(region).toContain(
      format === "ismap" ? "rectangle " : format === "imap_np" ? "rect /road " : 'shape="rect"'
    );
    expect(region).not.toContain("poly");
  }
});

test("edge polygons preserve label rectangles and skip invisible paths", async () => {
  const output = await render(
    'digraph { a->b[label="Road",labelURL="/label",edgeURL="/road"] }',
    "cmapx"
  );
  expect(output.split("\n").find((line) => line.includes('/label"'))).toContain('shape="rect"');
  for (const attributes of ["style=invis", ""]) {
    const input = `digraph { splines=none; a->b[edgeURL="/road",${attributes}] }`;
    expect(regions(await render(input, "cmapx"))).toEqual([]);
  }
});

test("edge polygons retain DPI, exact output limits and cancellation", async () => {
  const draw = (dpi: number, maxOutputBytes?: number, signal?: AbortSignal) =>
    renderGraph(
      source.replace("{", `{ dpi=${dpi};`),
      "cmapx",
      "neato",
      {},
      settings({ limits: { ...(maxOutputBytes === undefined ? {} : { maxOutputBytes }) } }),
      signal
    );
  const normal = await draw(72),
    scaled = await draw(144);
  const before = regions(new TextDecoder().decode(normal)).flatMap(coordinates).flat();
  const after = regions(new TextDecoder().decode(scaled)).flatMap(coordinates).flat();
  expect(after).toHaveLength(before.length);
  after.forEach((value, i) => expect(Math.abs(value - 2 * before[i]!)).toBeLessThanOrEqual(1));
  await expect(draw(72, normal.length - 1)).rejects.toThrow("output byte limit exceeded");
  expect(await draw(72, normal.length)).toEqual(normal);
  const reason = new Error("cancel edge map");
  await expect(draw(72, undefined, AbortSignal.abort(reason))).rejects.toBe(reason);
});

test("curve subdivision is bounded and unlinked curves need no hit geometry", async () => {
  const input =
    'digraph { a[pos="0,0!"]; b[pos="200,0!"]; a->b[edgeURL="/road",pos="0,0 0,1000000 200,1000000 200,0"] }';
  await expect(render(input, "cmapx", 2)).rejects.toThrow("edge map subdivision limit exceeded");
  expect(regions(await render(input.replace('edgeURL="/road",', ""), "cmapx", 2))).toEqual([]);
});

test("zero-length retained segments produce finite, bounded hit regions", async () => {
  const input =
    'digraph { dpi=72; a[pos="0,0!"]; b[pos="200,0!"]; a->b[edgeURL="/road",pos="50,50 50,50 50,50 50,50"] }';
  const polygons = regions(await render(input, "cmapx", 2)).map(coordinates);
  expect(polygons).toHaveLength(1);
  expect(polygons[0]).toHaveLength(4);
  for (const coordinate of polygons[0]!.flat()) expect(Number.isFinite(coordinate)).toBe(true);
  expect(
    Math.max(...polygons[0]!.map((p) => p[0]!)) - Math.min(...polygons[0]!.map((p) => p[0]!))
  ).toBe(6);
});
