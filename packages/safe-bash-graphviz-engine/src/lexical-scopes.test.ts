import { expect, test } from "vitest";
import { renderGraph, settings } from "./index.js";

// Recorded Graphviz 2.43.0 scopes: children inherit at declaration time.
const cases = [
  {
    name: "late-custom",
    source: "digraph G {subgraph s {a} tag=late}",
    expected: [{ name: "s", tag: "", label: "" }]
  },
  {
    name: "late-label",
    source: 'digraph G {subgraph cluster_s {a;b} label="Overall graph";a->b}',
    expected: [{ name: "cluster_s", tag: "", label: "" }]
  },
  {
    name: "late-nested",
    source: "digraph G {subgraph s {subgraph t {a} tag=local;b} tag=root;c}",
    expected: [
      { name: "s", tag: "local", label: "" },
      { name: "t", tag: "", label: "" }
    ]
  },
  {
    name: "early-custom",
    source: "digraph G {tag=early;subgraph s {a}}",
    expected: [{ name: "s", tag: "early", label: "" }]
  },
  {
    name: "changed-custom",
    source: "digraph G {tag=early;subgraph s {a} tag=late}",
    expected: [{ name: "s", tag: "early", label: "" }]
  },
  {
    name: "explicit-override",
    source: "digraph G {subgraph s {tag=local;a} tag=root}",
    expected: [{ name: "s", tag: "local", label: "" }]
  },
  {
    name: "explicit-empty",
    source: 'digraph G {subgraph s {tag="";a} tag=root}',
    expected: [{ name: "s", tag: "", label: "" }]
  },
  {
    name: "late-then-new",
    source: "digraph G {subgraph s {a} tag=late;subgraph t {b}}",
    expected: [
      { name: "s", tag: "", label: "" },
      { name: "t", tag: "late", label: "" }
    ]
  }
];

for (const format of ["json", "json0", "dot_json", "xdot_json"]) {
  test.each(cases)(`${format} preserves $name attribute scopes`, async ({ source, expected }) => {
    const graph = JSON.parse(
      new TextDecoder().decode(await renderGraph(source, format, "dot", {}, settings({})))
    );
    expect(
      graph.objects.slice(0, graph._subgraph_cnt).map((scope: Record<string, string>) => ({
        name: scope.name,
        tag: scope.tag ?? "",
        label: scope.label ?? ""
      }))
    ).toEqual(expected);
    const input = JSON.parse(
      new TextDecoder().decode(await renderGraph(source, "dot_json", "dot", {}, settings({})))
    );
    expect(graph.tag).toBe(input.tag);
    expect(graph.label).toBe(input.label);
  });

  test(`${format} preserves configured defaults through later source overrides`, async () => {
    const graph = JSON.parse(
      new TextDecoder().decode(
        await renderGraph(
          "digraph G { subgraph s { subgraph t { a } tag=local } tag=root; subgraph u { b } }",
          format,
          "dot",
          { graph: { tag: "configured", bgcolor: "aliceblue" } },
          settings({})
        )
      )
    );
    expect(graph).toMatchObject({ tag: "root", bgcolor: "aliceblue" });
    expect(graph.objects.slice(0, 3)).toMatchObject([
      { name: "s", tag: "local", bgcolor: "aliceblue" },
      { name: "t", tag: "configured", bgcolor: "aliceblue" },
      { name: "u", tag: "root", bgcolor: "aliceblue" }
    ]);
  });
}

test.each(["json", "json0"])(
  "%s retains geometry and membership with a late root label",
  async (format) => {
    const source = 'digraph G { subgraph cluster_s { a;b } label="Overall graph"; a->b }';
    const graph = JSON.parse(
      new TextDecoder().decode(await renderGraph(source, format, "dot", {}, settings({})))
    );
    expect(graph).toMatchObject({
      label: "Overall graph",
      bb: expect.any(String),
      lp: expect.any(String)
    });
    expect(graph.objects).toMatchObject([
      { name: "cluster_s", _gvid: 0, nodes: [1, 2], edges: [0], bb: expect.any(String) },
      {
        name: "a",
        _gvid: 1,
        pos: expect.any(String),
        width: expect.any(String),
        height: expect.any(String)
      },
      {
        name: "b",
        _gvid: 2,
        pos: expect.any(String),
        width: expect.any(String),
        height: expect.any(String)
      }
    ]);
    expect(graph.edges).toMatchObject([{ _gvid: 0, tail: 1, head: 2, pos: expect.any(String) }]);
    expect(graph.objects[0].label ?? "").toBe("");
    expect(graph.objects[0]).not.toHaveProperty("lp");
    if (format === "json") {
      expect(graph.objects[0]._draw_).not.toHaveLength(0);
      expect(graph.objects[0]).not.toHaveProperty("_ldraw_");
      expect(graph.objects[1]._draw_).not.toHaveLength(0);
      expect(graph.edges[0]._draw_).not.toHaveLength(0);
    }
  }
);
