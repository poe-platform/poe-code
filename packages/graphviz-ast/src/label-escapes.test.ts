import { expect, test } from "vitest";
import { layoutGraph, parseDot, renderSvg, serializeDot } from "./index.js";

// Recorded Graphviz escString semantics; no native renderer is needed by these tests.
test.each([
  ["digraph", "->", "-&gt;"],
  ["graph", "--", "--"]
])(
  "%s expands graph and edge names before measuring and rendering",
  (kind, operator, xmlOperator) => {
    const source = String.raw`${kind} Named { label="\G"; a ${operator} b [label="\T / \H / \E / \G"]; a [label="\N\lsecond\rthird\n"] }`;
    const ast = parseDot(source);
    const layout = layoutGraph(ast);
    const svg = renderSvg(layout);
    expect(svg).toContain(">Named</text>");
    expect(svg).toContain(`>a / b / a${xmlOperator}b / Named</text>`);
    expect(svg).toContain('text-anchor="start"');
    expect(svg).toContain('text-anchor="end"');
    expect(svg).toContain(">a</text>");
    expect(svg).toContain(">second</text>");
    expect(svg).toContain(">third</text>");
    expect(renderSvg(layoutGraph(parseDot(serializeDot(ast))))).toBe(svg);
  }
);

test("literal escapes stay literal and replacements are not expanded again", () => {
  const source = String.raw`digraph "Named\G" { label="\G / \\G"; "a\T" -> b [label="\T / \H / \E / \\T / \\H / \\E"]; c [label="\\N / \\n / \\ / \N"] }`;
  const ast = parseDot(source);
  const svg = renderSvg(layoutGraph(ast));
  expect(parseDot(serializeDot(ast))).toEqual(ast);
  expect(renderSvg(layoutGraph(parseDot(serializeDot(ast))))).toBe(svg);
  expect(svg).toContain(String.raw`>Named\G / \G</text>`);
  expect(svg).toContain(String.raw`>a\T / b / a\T-&gt;b / \T / \H / \E</text>`);
  expect(svg).toContain(String.raw`>\N / \n / \ / c</text>`);
});

test.each(["graph", "edge"])("expanded %s label width fits the canvas", (target) => {
  const name = "W".repeat(40);
  const source =
    target === "graph"
      ? String.raw`digraph ${name} { label="\G\G"; a }`
      : String.raw`digraph { ${name} [label="x"]; ${name} -> b [label="\T\T"] }`;
  const layout = layoutGraph(parseDot(source));
  expect(layout.width).toBeGreaterThanOrEqual(80 * 14 * 0.944);
  expect(renderSvg(layout)).toContain(`>${name}${name}</text>`);
});

test("admits expanded labels against a shared UTF-8 output budget before geometry", () => {
  const ast = parseDot(String.raw`digraph "🦋🦋" { label="\G\G"; a -> b [label="\G\G"] }`);
  expect(() => layoutGraph(ast, { maxOutputBytes: 31 })).toThrow("output byte limit exceeded");
});

test("counts repeated default expansions against layout work", () => {
  const ast = parseDot(String.raw`digraph ${"W".repeat(20)} { edge [label="\G\G"]; a -> b -> c }`);
  expect(() => layoutGraph(ast, { maxLayoutCost: 79 })).toThrow("graph layout cost limit exceeded");
  expect(() => layoutGraph(ast, { maxLayoutCost: 80 })).not.toThrow();
});

test("keeps escaped quote and backslash labels through serialization", () => {
  for (const label of [
    String.raw`a\"b`,
    String.raw`a\\\"b`,
    String.raw`a\\`,
    String.raw`\\N`,
    String.raw`\G`
  ]) {
    const ast = parseDot(`digraph Named { a [label="${label}"] }`);
    expect(parseDot(serializeDot(ast))).toEqual(ast);
  }
});

test("plain labels do not allocate an expansion or consume its budget", () => {
  const ast = parseDot('digraph { a [label="é🦋"] }');
  expect(() => layoutGraph(ast, { maxOutputBytes: 0, maxLayoutCost: 0 })).not.toThrow();
});
