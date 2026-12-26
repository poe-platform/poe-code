import { expect, test } from "vitest";
import { layoutGraph, parseDot, renderSvg } from "./index.js";

test.each(["a", "a -> b"])(
  "renders an external label alongside the normal label on %s",
  (target) => {
    const graph = layoutGraph(parseDot(`digraph { ${target} [label=MAIN, xlabel=EXTERNAL] }`));
    const svg = renderSvg(graph);
    expect(svg).toContain(">MAIN</text>");
    expect(svg).toContain(">EXTERNAL</text>");
  }
);

test.each(["a", "a -> b"])(
  "keeps Unicode external labels inside the canvas with an empty label on %s",
  (target) => {
    const graph = layoutGraph(
      parseDot(`digraph { ${target} [label="", xlabel="外部 🦋\\n第二行"] }`)
    );
    expect(renderSvg(graph)).toContain(">外部 🦋</text>");
    expect(renderSvg(graph)).toContain(">第二行</text>");
    const owner = target === "a" ? graph.nodes[0]! : graph.edges[0]!;
    expect(owner.xlabel).toBeDefined();
    const label = owner.xlabel!;
    expect(label.x - label.width / 2).toBeGreaterThanOrEqual(0);
    expect(label.y - label.height / 2).toBeGreaterThanOrEqual(0);
    expect(label.x + label.width / 2).toBeLessThanOrEqual(graph.width);
    expect(label.y + label.height / 2).toBeLessThanOrEqual(graph.height);
    expect(Number.isFinite(graph.width * graph.height)).toBe(true);
  }
);

test("external labels avoid a nearby node without changing node spacing", () => {
  const positions = [
    { x: 100, y: 100 },
    { x: 50, y: 65 }
  ];
  const graph = layoutGraph(parseDot("digraph { a [xlabel=EXTERNAL]; b }"), { positions });
  const label = graph.nodes[0]!.xlabel!;
  for (const node of graph.nodes) {
    expect(
      Math.abs(label.x - node.x) >= (label.width + node.width) / 2 ||
        Math.abs(label.y - node.y) >= (label.height + node.height) / 2
    ).toBe(true);
  }
  expect(graph.nodes[0]!.x - graph.nodes[1]!.x).toBeCloseTo(50);
  expect(graph.nodes[0]!.y - graph.nodes[1]!.y).toBeCloseTo(35);
});

test("external labels use node-name expansion, HTML and inherited styling", () => {
  const graph = layoutGraph(
    parseDot('digraph { node [xlabel="\\N", fontcolor=red]; named; a -> b [xlabel=<<B>外部</B>>] }')
  );
  const node = graph.nodes[0]!;
  expect(node.xlabel!.width).toBeGreaterThan(0);
  expect(renderSvg(graph)).toContain('fill="#ff0000">named</text>');
  expect(renderSvg(graph)).toContain('font-weight="bold">外部</text>');
});

test.each([
  'node [xlabel="&&&&"]; a; b',
  'long_node_name [xlabel="\\N\\N\\N"]',
  'a [xlabel="\\n\\n\\n"]',
  'a [xlabel="\n\n\n"]',
  'a [xlabel="X", fontname="a very long font family name"]',
  'a [xlabel="X", URL="https://example.com/a/very/long/path"]'
])("admits expanded external labels before allocating their text: %s", (source) => {
  expect(() => layoutGraph(parseDot(`digraph { ${source} }`), { maxOutputBytes: 20 })).toThrow(
    "output byte limit exceeded"
  );
});

test("absent, empty and invisible external labels do not add bounds", () => {
  for (const source of ["a", 'a [xlabel=""]', "a [xlabel=HIDDEN, style=invis]"]) {
    const graph = layoutGraph(parseDot(`digraph { ${source} }`));
    expect(graph.nodes[0]!.xlabel).toBeUndefined();
    expect(renderSvg(graph)).not.toContain("HIDDEN</text>");
  }
});

test("external labels are placed after ratio scaling without changing node spacing", () => {
  const plain = layoutGraph(parseDot("digraph { ratio=2; a -> b }"));
  const labeled = layoutGraph(
    parseDot('digraph { ratio=2; a [xlabel="A very long external label"]; a -> b }')
  );
  for (const axis of ["x", "y"] as const) {
    expect(labeled.nodes[0]![axis] - labeled.nodes[1]![axis]).toBeCloseTo(
      plain.nodes[0]![axis] - plain.nodes[1]![axis]
    );
  }
});
