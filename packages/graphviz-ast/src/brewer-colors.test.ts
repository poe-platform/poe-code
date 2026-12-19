import { expect, test } from "vitest";
import { graphvizColor } from "./colors.js";
import { layoutGraph, parseDot, renderSvg } from "./index.js";

// Recorded Graphviz Brewer table: https://graphviz.org/doc/info/colors.html#brewer
const colors = [
  ["accent3", "1", "#7fc97f"],
  ["accent3", "3", "#fdc086"],
  ["oranges9", "1", "#fff5eb"],
  ["oranges9", "9", "#7f2704"],
  ["greens9", "1", "#f7fcf5"],
  ["greens9", "9", "#00441b"],
  ["spectral11", "1", "#9e0142"],
  ["spectral11", "11", "#5e4fa2"]
] as const;

test.each(colors)("resolves %s/%s backgrounds like literal RGB", (scheme, index, rgb) => {
  const source = (color: string, context: string = scheme) =>
    `digraph { colorscheme="${context}"; bgcolor="${color}"; a -> b }`;
  const literal = renderSvg(layoutGraph(parseDot(source(rgb))));
  for (const [color, context] of [[index, scheme], [`/${scheme}/${index}`, ""],
    [`/${scheme}/${index}`, "blues3"], [`//${index}`, scheme]] as const) {
    const layout = layoutGraph(parseDot(source(color, context)));
    const svg = renderSvg(layout);
    expect(svg).toBe(literal);
    expect(svg).toContain(`fill="${rgb}"`);
    expect(layout.attributes.bgcolor).toBe(color);
    expect(() => renderSvg(layout, new TextEncoder().encode(svg).length - 1)).toThrow("output byte limit");
  }
});

test.each(["0", "4", "-1", "1.5", "1e0", "constructor", "__proto__", "x".repeat(100_000)])(
  "does not resolve invalid palette indices %#", value => {
    expect(graphvizColor(value, "accent3")).toBe(value);
  }
);

test("preserves literals and unknown schemes, and resolves qualified overrides", () => {
  expect(graphvizColor("#AbCDef80", "accent3")).toBe("#AbCDef80");
  expect(graphvizColor("1", "unknown")).toBe("1");
  expect(graphvizColor("/unknown/gold", "accent3")).toBe("/unknown/gold");
  expect(graphvizColor("/accent3/4", "greens9")).toBe("/accent3/4");
  expect(graphvizColor("1", "constructor")).toBe("1");
  expect(graphvizColor("1", "x".repeat(100_000))).toBe("1");
  expect(graphvizColor("/accent3/1", "x".repeat(100_000))).toBe("#7fc97f");
  expect(graphvizColor("/ACCENT3/1", "greens9")).toBe("#7fc97f");
  expect(graphvizColor("1", "ACCENT3")).toBe("#7fc97f");
});
