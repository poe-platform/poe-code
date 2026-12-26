import { expect, test } from "vitest";
import { layoutGraph, parseDot, renderSvg } from "./index.js";

test.each([
  ['headlabel="HEAD"', ["HEAD"]],
  ['taillabel="TAIL"', ["TAIL"]],
  ['headlabel="HEAD",taillabel="TAIL",label="MAIN"', ["HEAD", "TAIL", "MAIN"]]
])("renders endpoint labels: %s", (attributes, labels) => {
  const graph = layoutGraph(parseDot(`digraph { a -> b [${attributes}] }`));
  const svg = renderSvg(graph);
  for (const label of labels) expect(svg).toContain(`>${label}</text>`);
});

// https://graphviz.org/docs/attrs/labelangle/ and /labeldistance/: 10-point polar radius.
test.each(["TB", "LR", "BT", "RL"])(
  "places labels relative to both %s endpoint tangents",
  (rankdir) => {
    const graph = layoutGraph(
      parseDot(
        `digraph { rankdir=${rankdir}; a -> b [headlabel=HEAD,taillabel=TAIL,labeldistance=3,labelangle=90] }`
      )
    );
    const edge = graph.edges[0]!;
    expect(edge.endpointLabels).toHaveLength(2);
    for (const [i, label] of edge.endpointLabels!.entries()) {
      const origin = i === 0 ? edge.points[0]! : edge.points.at(-1)!;
      const toward = i === 0 ? edge.points[1]! : edge.points.at(-2)!;
      const dx = toward.x - origin.x,
        dy = toward.y - origin.y;
      const length = Math.hypot(dx, dy);
      expect(label.x - origin.x).toBeCloseTo((30 * dy) / length);
      expect(label.y - origin.y).toBeCloseTo((-30 * dx) / length);
    }
  }
);

test("keeps endpoint typography independent of the main label", () => {
  const svg = renderSvg(
    layoutGraph(
      parseDot(
        `digraph { a -> b [label=MAIN,headlabel=HEAD,taillabel=TAIL,fontname=Helvetica,fontsize=19,fontcolor=blue,labelfontname=Courier,labelfontsize=24,labelfontcolor=red] }`
      )
    )
  );
  for (const value of ["HEAD", "TAIL"])
    expect(svg).toContain(`font-family="Courier" font-size="24" fill="#ff0000">${value}</text>`);
  expect(svg).toContain('font-family="Helvetica" font-size="19" fill="#0000ff">MAIN</text>');
  const fallback = renderSvg(
    layoutGraph(
      parseDot("digraph { a -> b [headlabel=HEAD,fontname=Helvetica,fontsize=19,fontcolor=blue] }")
    )
  );
  expect(fallback).toContain('font-family="Helvetica" font-size="19" fill="#0000ff">HEAD</text>');
});

test.each(["a -> b", "a -> a", "a:e -> b:w", "a -> b [lhead=cluster_b,ltail=cluster_a]"])(
  "keeps multiline labels bounded after routing %s",
  (edge) => {
    const graph = layoutGraph(
      parseDot(`digraph {
    compound=true; ratio=2; label="GRAPH";
    subgraph cluster_a { a [xlabel=EXTERNAL] } subgraph cluster_b { b }
    edge [headlabel="HEAD\\n外部",taillabel="TAIL\\n🦋",labeldistance=20,labelfontsize=24];
    ${edge}
  }`)
    );
    for (const label of graph.edges[0]!.endpointLabels!) {
      expect(label.x - label.width / 2).toBeGreaterThanOrEqual(0);
      expect(label.y - label.height / 2).toBeGreaterThanOrEqual(0);
      expect(label.x + label.width / 2).toBeLessThanOrEqual(graph.width);
      expect(label.y + label.height / 2).toBeLessThanOrEqual(graph.height);
    }
    const e = graph.edges[0]!;
    for (const [i, label] of e.endpointLabels!.entries()) {
      const origin = i === 0 ? e.points[0]! : e.points.at(-1)!;
      expect(Math.hypot(label.x - origin.x, label.y - origin.y)).toBeCloseTo(200);
    }
    expect(Number.isFinite(graph.width * graph.height)).toBe(true);
    expect(renderSvg(graph)).toContain(">外部</text>");
  }
);

test("preserves HTML endpoint labels and literal angle brackets", () => {
  const svg = renderSvg(
    layoutGraph(parseDot('digraph { a -> b [headlabel=<<B>HEAD</B>>,taillabel="<B>TAIL</B>"] }'))
  );
  expect(svg).toContain('font-weight="bold"');
  expect(svg).toContain(">HEAD</text>");
  expect(svg).toContain("&lt;B&gt;TAIL&lt;/B&gt;</text>");
});

test("ignores empty and invisible labels and supports zero distance", () => {
  const graph = layoutGraph(
    parseDot(
      'digraph { a -> b [headlabel=HEAD,labeldistance=0]; a -> c [headlabel=""]; b -> c [style=invis,taillabel=HIDDEN] }'
    )
  );
  expect(graph.edges.map((e) => e.endpointLabels!.length)).toEqual([1, 0, 0]);
  expect(graph.edges[0]!.endpointLabels![0]).toMatchObject(graph.edges[0]!.points.at(-1)!);
  expect(renderSvg(graph)).not.toContain("HIDDEN</text>");
});

test.each(['labeldistance="1e308"', 'labelfontsize="1e308"'])(
  "rejects overflowing endpoint geometry: %s",
  (attribute) => {
    expect(() => layoutGraph(parseDot(`digraph { a -> b [headlabel=HEAD,${attribute}] }`))).toThrow(
      "finite"
    );
  }
);
