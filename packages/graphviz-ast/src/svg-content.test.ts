import { expect, test } from "vitest";
import { layoutGraph, parseDot, renderSvg } from "./index.js";

const svg = (source: string) => renderSvg(layoutGraph(parseDot(source)));

// Graphviz's documented arrow primitives and polygon shapes carry distinct geometry.
test.each(["diamond", "odiamond", "dot", "box", "tee", "vee", "crow", "inv", "curve", "icurve"])(
  "preserves the %s arrowhead",
  (arrowhead) => {
    const source = (head: string) => `digraph { a -> b [arrowhead=${head}] }`;
    expect(svg(source(arrowhead))).not.toBe(svg(source("normal")));
  }
);

test("renders diamond arrowheads as four vertices and keeps normal/none behavior", () => {
  const diamond = svg("digraph { a -> b [arrowhead=diamond] }");
  const points = diamond.split("<polygon").at(-1)!.split('points="')[1]!.split('"')[0]!.split(" ");
  expect(points).toHaveLength(4);
  expect(svg("digraph { a -> b [arrowhead=none] }")).not.toContain("<polygon");
  expect(svg("digraph { a -> b [arrowhead=normal] }")).toContain("<polygon");
  expect(svg("digraph { a -> b [dir=back,arrowtail=odiamond] }")).toContain('fill="none"');
});

test.each([
  ["hexagon", 6],
  ["pentagon", 5],
  ["octagon", 8],
  ["triangle", 3]
])("renders %s polygon vertices", (shape, vertices) => {
  const output = svg(`graph { a [shape=${shape}] }`);
  expect(output).toContain("<polygon");
  expect(output.split('points="')[1]!.split('"')[0]!.split(" ")).toHaveLength(vertices);
});

test("preserves HTML typography, table cells, borders, backgrounds and links", () => {
  const output = svg(
    `digraph { a [shape=none,label=<<TABLE BORDER="1" CELLBORDER="1"><TR><TD BGCOLOR="yellow" HREF="https://example.com/cell"><B>Bold</B></TD><TD><I>Italic</I><BR/><FONT COLOR="red" POINT-SIZE="20">Red</FONT></TD></TR></TABLE>>] }`
  );
  expect(output).toContain('font-weight="bold"');
  expect(output).toContain('font-style="italic"');
  expect(output).toContain('font-size="20"');
  expect(output).toContain('fill="#ff0000"');
  expect(output).toContain('fill="#ffff00"');
  expect(output).toContain('href="https://example.com/cell"');
  expect(output.split("<rect")).toHaveLength(5);
  expect(output).not.toContain("<TABLE");
  const wide = layoutGraph(
    parseDot(
      'graph { a [shape=none,label=<<TABLE CELLPADDING="30"><TR><TD>A</TD><TD>B</TD></TR></TABLE>>] }'
    )
  );
  const plain = layoutGraph(parseDot('graph { a [shape=none,label="A B"] }'));
  expect(wide.nodes[0]!.width).toBeGreaterThan(plain.nodes[0]!.width + 100);
});

test("preserves graph, cluster, node and edge hyperlinks with escaped attributes", () => {
  const output = svg(
    `digraph { URL="https://example.com/graph"; subgraph cluster_a { href="/cluster"; a [URL="https://example.com/?a=1&b=2",target="_blank",tooltip="A & B"] } a -> b [href="/edge"]; }`
  );
  for (const link of [
    "https://example.com/graph",
    "/cluster",
    "https://example.com/?a=1&amp;b=2",
    "/edge"
  ])
    expect(output).toContain(`href="${link}"`);
  expect(output).toContain('target="_blank"');
  expect(output).toContain("A &amp; B");
  expect(svg('graph { a [label="A & B"] }')).toContain("A &amp; B");
});

// https://graphviz.org/doc/info/arrows.html: primitive order, modifiers and at most four shapes.
test("preserves compound arrowheads, open tails and half dots", () => {
  const output = svg("digraph { a -> b [dir=both,arrowhead=diamondobox,arrowtail=ldot] }");
  expect(output.split("<polygon")).toHaveLength(3);
  expect(output).toContain('class="arrowtail"><path fill="#000000"');
  expect(output).toContain('<polygon fill="none"');
  expect(() => svg("digraph { a -> b [arrowhead=normalnormalnormalnormalnormal] }")).toThrow(
    "at most four"
  );
});

test("keeps polygon edges attached to the drawn boundary", () => {
  const layout = layoutGraph(parseDot("digraph { a [shape=hexagon]; a:ne -> b }"));
  const node = layout.nodes[0]!;
  const tip = layout.edges[0]!.points[0]!;
  const dx = tip.x - node.x,
    dy = tip.y - node.y;
  // A hexagon's upper-right side joins (w/4,-h/2) and (w/2,0).
  expect(dx / (node.width / 2) - dy / node.height).toBeCloseTo(1);
});

test("rejects unsupported content and excessive HTML expansion explicitly", () => {
  expect(() => svg("graph { a [shape=customshape] }")).toThrow("Unsupported DOT shape");
  expect(() => svg('graph { a [label=<<IMG SRC="https://example.com/image.png"/>>] }')).toThrow(
    "Unsupported DOT HTML tag"
  );
  expect(() =>
    svg('graph { a [label=<<TABLE><TR><TD COLSPAN="257">A</TD></TR></TABLE>>] }')
  ).toThrow("cell span");
  expect(() => svg("graph { a [shape=polygon,sides=257] }")).toThrow("256 sides");
});

test("keeps HTML cell links independent from node links", () => {
  const output = svg(
    'graph { a [URL="/node",label=<<TABLE HREF="/table"><TR><TD HREF="/cell"><U>link &amp; text</U></TD></TR></TABLE>>] }'
  );
  expect(output).toContain('href="/node"');
  expect(output).toContain('href="/table"');
  expect(output).toContain('href="/cell"');
  expect(output).toContain('text-decoration="underline"');
  const tags = output.split("<");
  let links = 0;
  for (const tag of tags) {
    if (tag.startsWith("a ")) expect(++links).toBe(1);
    if (tag.startsWith("/a>")) links--;
  }
  expect(links).toBe(0);
});

test("reserves space for tall HTML graph and cluster labels", () => {
  const label =
    '<TABLE CELLPADDING="20"><TR><TD><B>Large heading</B></TD></TR><TR><TD>Second line</TD></TR></TABLE>';
  const base = layoutGraph(parseDot("graph { subgraph cluster_a { a } }"));
  const graph = layoutGraph(
    parseDot(`graph { label=<${label}>; subgraph cluster_a { label=<${label}>; a } }`)
  );
  expect(graph.height).toBeGreaterThan(base.height + 150);
  expect(graph.clusters[0]!.height).toBeGreaterThan(base.clusters[0]!.height + 80);
  expect(graph.clusters[0]!.width).toBeGreaterThan(base.clusters[0]!.width + 30);
});
