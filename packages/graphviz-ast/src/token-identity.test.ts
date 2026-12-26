import { expect, test } from "vitest";
import { assignAttributes, htmlIds, isHtmlId, layoutGraph, parseDot, renderSvg, serializeDot, type Attributes } from "./index.js";

test("public attribute merging retains lexical kinds across independent and literal updates", () => {
  const attributes: Attributes = { label: "<Hello>", [htmlIds]: { label: "<Hello>" } };
  assignAttributes(attributes, { custom: "<value>", [htmlIds]: { custom: "<value>" } });
  expect(isHtmlId(attributes, "label", attributes.label)).toBe(true);
  expect(isHtmlId(attributes, "custom", attributes.custom)).toBe(true);
  assignAttributes(attributes, { label: "<Hello>" });
  expect(isHtmlId(attributes, "label", attributes.label)).toBe(false);
  expect(isHtmlId(attributes, "custom", attributes.custom)).toBe(true);
});

test.each([
  'digraph{a[label="<B>Hello</B>"]}',
  'digraph "<graph>" { subgraph "<group>" { "<node>":"<port>" -> b ["<key>"="<value>"] } }',
  'digraph{a[label="<B>" + "Hello</B>"];b[label=<<B>Hello</B>>]}',
  'digraph{a[label=<old>][label="<new>",__proto__=<value>]}',
  "digraph <graph> { subgraph <group> { <node>:<port> -> b [<key>=<value>] } }"
])("preserves token identity through canonical output: %s", (source) => {
  const graph = parseDot(source);
  expect(parseDot(serializeDot(graph))).toEqual(graph);
});

test("edits use literal strings unless explicitly marked as HTML", () => {
  const graph = parseDot("digraph{a[label=<<B>Old</B>>]}");
  const node = graph.statements[0]!;
  if (node.kind !== "node") throw new Error("Expected node");
  node.attributes = { ...node.attributes, label: "<new>" };
  expect(renderSvg(layoutGraph(graph))).toContain("&lt;new&gt;</text>");
  expect(serializeDot(graph)).toContain('"label"="<new>"');
  node.attributes[htmlIds] = { label: "<new>" };
  expect(renderSvg(layoutGraph(graph))).toContain(">new</text>");
  expect(serializeDot(graph)).toContain('"label"=<new>');
});

test("charges escaped UTF-8 serialization bytes at the exact boundary", () => {
  const graph = parseDot(String.raw`digraph{"🦋"[label="<é>\"\\"]}`);
  const output = serializeDot(graph);
  const bytes = new TextEncoder().encode(output).length;
  expect(serializeDot(graph, bytes)).toBe(output);
  expect(() => serializeDot(graph, bytes - 1)).toThrow("output byte limit exceeded");
});

test("renders identical quoted and HTML spelling with distinct semantics after edits", () => {
  const graph = parseDot('digraph{a[label="<<B>Hello</B>>"];b[label=<<B>Hello</B>>];"<literal>"}');
  for (const statement of graph.statements) {
    if (statement.kind === "node") statement.attributes.color = "blue";
  }
  const svg = renderSvg(layoutGraph(parseDot(serializeDot(graph))));
  expect(svg).toContain("&lt;&lt;B&gt;Hello&lt;/B&gt;&gt;</text>");
  expect(svg).toContain("&lt;literal&gt;</text>");
  expect(svg).toContain('font-weight="bold"');
  expect(svg).toContain(">Hello</text>");
});

test("keeps label token kinds across defaults, overrides, clusters and strict edges", () => {
  const graph = parseDot(`strict digraph {
    label="<graph>";
    node [label=<<B>Inherited</B>>]; a [color=red];
    b [label="<<B>Inherited</B>>"];
    subgraph cluster_a { label="<cluster>"; c [label="<node>"]; }
    edge [label=<<I>Edge</I>>]; a -> b [color=red];
    a -> b [label="<<I>Edge</I>>"];
  }`);
  const svg = renderSvg(layoutGraph(graph));
  for (const literal of [
    "&lt;graph&gt;",
    "&lt;cluster&gt;",
    "&lt;node&gt;",
    "&lt;&lt;B&gt;Inherited&lt;/B&gt;&gt;",
    "&lt;&lt;I&gt;Edge&lt;/I&gt;&gt;"
  ])
    expect(svg).toContain(`${literal}</text>`);
  expect(svg).toContain('font-weight="bold"');
});
