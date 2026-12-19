import { expect, test } from "vitest";
import { renderGraph, settings } from "./index.js";

// Graphviz 16.1.3 (@viz-js/viz 3.32.0) emits polygon regions with these vertex
// counts. Coordinates follow this renderer's layout, rather than Graphviz's.
const shapes = [
  ["diamond", 4],
  ["triangle", 3],
  ["hexagon", 6],
  ["octagon", 8],
  ["parallelogram", 4]
] as const;
const source = (shape: string, dpi = 96) =>
  `digraph Places { dpi=${dpi}; a[shape=${shape},URL="/a"] }`;

function coordinates(output: string, format: string): number[] {
  return format === "imap"
    ? output
        .split("\n")[1]!
        .split(" ")
        .slice(2)
        .flatMap((point) => point.split(",").map(Number))
    : output.split('coords="')[1]!.split('"')[0]!.split(",").map(Number);
}

test.each(shapes)("%s maps follow the rendered outline (%i vertices)", async (shape, count) => {
  const svg = new TextDecoder().decode(
    await renderGraph(source(shape), "svg", "neato", {}, settings({}))
  );
  const vertices = svg
    .split('points="')[1]!
    .split('"')[0]!
    .split(" ")
    .flatMap((point) => point.split(",").map((value) => Math.round((Number(value) * 96) / 72)));
  expect(vertices).toHaveLength(count * 2);
  for (const format of ["cmap", "cmapx", "imap"]) {
    const output = new TextDecoder().decode(
      await renderGraph(source(shape), format, "neato", {}, settings({}))
    );
    expect(output).toContain(format === "imap" ? "poly /a " : 'shape="poly"');
    expect(output).toContain(format === "imap" ? "/a " : 'href="/a"');
    expect(coordinates(output, format)).toEqual(vertices);
  }
});

test("diamond excludes empty bounding-box corners and scales with DPI", async () => {
  for (const dpi of [72, 144]) {
    const output = new TextDecoder().decode(
      await renderGraph(source("diamond", dpi), "cmapx", "dot", {}, settings({}))
    );
    const values = coordinates(output, "cmapx");
    expect(values).toHaveLength(8);
    const xs = values.filter((_, i) => i % 2 === 0);
    const ys = values.filter((_, i) => i % 2 === 1);
    const left = Math.min(...xs),
      right = Math.max(...xs);
    const top = Math.min(...ys),
      bottom = Math.max(...ys);
    expect(values).toEqual([
      Math.round((left + right) / 2),
      top,
      right,
      Math.round((top + bottom) / 2),
      Math.round((left + right) / 2),
      bottom,
      left,
      Math.round((top + bottom) / 2)
    ]);
    expect(right - left).toBe((54 * dpi) / 72);
  }
});

test.each(["cmapx_np", "imap_np", "ismap"])(
  "%s keeps polygon bounds rectangular",
  async (format) => {
    const output = new TextDecoder().decode(
      await renderGraph(source("diamond"), format, "neato", {}, settings({}))
    );
    expect(output).toContain(
      format === "cmapx_np" ? 'shape="rect"' : format === "ismap" ? "rectangle " : "rect /a "
    );
    expect(output).not.toContain("poly");
  }
);

test.each(["cmap", "cmapx", "imap"])(
  "%s preserves box regions and polygon output budgets",
  async (format) => {
    const box = new TextDecoder().decode(
      await renderGraph(source("box"), format, "neato", {}, settings({}))
    );
    expect(box).toContain(format === "imap" ? "rect /a " : 'shape="rect"');
    expect(coordinates(box, format)).toHaveLength(4);
    const expected = await renderGraph(source("octagon"), format, "neato", {}, settings({}));
    await expect(
      renderGraph(
        source("octagon"),
        format,
        "neato",
        {},
        settings({ limits: { maxOutputBytes: expected.length - 1 } })
      )
    ).rejects.toThrow("output byte limit exceeded");
    expect(
      await renderGraph(
        source("octagon"),
        format,
        "neato",
        {},
        settings({ limits: { maxOutputBytes: expected.length } })
      )
    ).toEqual(expected);
    const reason = new Error("cancel polygon map");
    await expect(
      renderGraph(source("octagon"), format, "neato", {}, settings({}), AbortSignal.abort(reason))
    ).rejects.toBe(reason);
  }
);
