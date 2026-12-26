import { expect, test } from "vitest";
import { layoutGraph, parseDot, renderSvg, serializeDot } from "@poe-code/graphviz-ast";
import { renderGraph, settings } from "./index.js";
import { structuredOutput } from "./structured-output.js";
import reference from "./fixtures/html-json-2.43.0.json" with { type: "json" };

const render = async (source: string, format: string, engine = "dot") =>
  new TextDecoder().decode(await renderGraph(source, format, engine, {}, settings({})));
const formats = ["json", "json0", "dot_json", "xdot_json"] as const;

// Recorded Graphviz 2.43.0 values agree across these formats and layouts.
// Geometry is intentionally excluded: the portable layout has its own coordinates.
test.each(formats)("%s exports native HTML-token values", async (format) => {
  for (const engine of ["dot", "neato"]) {
    for (const sample of reference.cases) {
      const result = JSON.parse(await render(sample.source, format, engine));
      const object = sample.target === "graph" ? result
        : sample.target === "edge" ? result.edges[0] : result.objects[0];
      expect(object[sample.attribute], `${engine}: ${sample.name}`).toBe(sample.expected);
    }
  }
});

test.each(formats)("%s preserves entities, lexical overrides and graph references", async (format) => {
  const source = `digraph <Graph> {
    label=<<B>A &amp; B</B>>; custom=<first>; other=<second>;
    subgraph <group> {
      label="<<B>A &amp; B</B>>";
      node [custom=<default>]; edge [custom=<edge>];
      <alpha> [label=<<B>A &amp; B</B>>];
      "<literal>" [label="<Hello>", custom="<default>"];
      <alpha> -> "<literal>" [label=<Edge>];
    }
  }`;
  const result = JSON.parse(await render(source, format));
  expect(result).toMatchObject({ name: "Graph", label: "<B>A &amp; B</B>", custom: "first", other: "second" });
  expect(result.objects).toMatchObject([
    { name: "group", _gvid: 0, nodes: [1, 2], edges: [0], label: "<<B>A &amp; B</B>>", custom: "first", other: "second" },
    { name: "alpha", _gvid: 1, label: "<B>A &amp; B</B>", custom: "default" },
    { name: "<literal>", _gvid: 2, label: "<Hello>", custom: "<default>" }
  ]);
  expect(result.edges).toMatchObject([{ _gvid: 0, tail: 1, head: 2, label: "Edge", custom: "edge" }]);
});

test("JSON serialization leaves canonical DOT and visible labels intact", async () => {
  const source = 'digraph <Graph> { <alpha> [label=<<B>Hello &amp; world</B>>]; b [label="<Hello>"] }';
  const ast = parseDot(source);
  const graph = layoutGraph(ast);
  const originalSvg = renderSvg(graph);
  const canonical = await render(source, "canon");
  expect(parseDot(canonical)).toEqual(parseDot(source));
  for (const format of formats) structuredOutput(ast, graph, format);
  expect(serializeDot(ast)).toBe(canonical);
  expect(renderSvg(graph)).toBe(originalSvg);
  const svg = await render(source, "svg");
  expect(svg).toContain('font-weight="bold"');
  expect(svg).toContain("Hello &amp; world</text>");
  expect(svg).toContain("&lt;Hello&gt;</text>");
});
