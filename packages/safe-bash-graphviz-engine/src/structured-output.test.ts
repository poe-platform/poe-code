import { expect, test } from "vitest";
import { parseDot } from "@poe-code/graphviz-ast";
import { renderGraph, settings, layoutCommand } from "./index.js";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";

const source =
  'digraph G { graph [label="Graph"]; node [shape=ellipse,style=solid]; subgraph cluster_group { label="Group"; a; b; } a -> b [label="edge"]; a -> b [label="parallel"]; }';
const render = async (input: string, format: string, engine = "dot") =>
  new TextDecoder().decode(await renderGraph(input, format, engine, {}, settings({})));

// Graphviz's documented JSON/xdot contract: objects have graph-wide IDs,
// edge endpoints reference those IDs, and drawing operations carry geometry.
// Coordinates intentionally depend on this engine's own bounded layout.
test("JSON exposes Graphviz objects, edge references and drawing operations", async () => {
  const result = JSON.parse(await render(source, "json"));
  expect(result).toMatchObject({
    name: "G",
    directed: true,
    strict: false,
    _subgraph_cnt: 1,
    xdotversion: "1.7",
    label: "Graph"
  });
  expect(result).not.toHaveProperty("attributes");
  expect(result).not.toHaveProperty("nodes");
  expect(result.objects.map((object: any) => [object._gvid, object.name])).toEqual([
    [0, "cluster_group"],
    [1, "a"],
    [2, "b"]
  ]);
  expect(result.objects[0]).toMatchObject({
    nodes: [1, 2],
    label: "Group",
    bb: expect.any(String),
    lp: expect.any(String)
  });
  expect(result.objects[1]).toMatchObject({
    pos: expect.any(String),
    width: expect.any(String),
    height: expect.any(String),
    _draw_: expect.arrayContaining([{ op: "e", rect: expect.any(Array) }])
  });
  expect(result.objects[1]._ldraw_).toContainEqual(
    expect.objectContaining({
      op: "T",
      text: "a",
      align: "c",
      pt: expect.any(Array),
      width: expect.any(Number)
    })
  );
  expect(result.edges).toHaveLength(2);
  for (const [index, edge] of result.edges.entries()) {
    expect(edge).toMatchObject({
      _gvid: index,
      tail: 1,
      head: 2,
      pos: expect.any(String),
      lp: expect.any(String),
      _draw_: expect.arrayContaining([
        expect.objectContaining({ op: "b", points: expect.any(Array) })
      ]),
      _hdraw_: expect.arrayContaining([expect.objectContaining({ op: "P" })])
    });
    expect(edge._ldraw_).toContainEqual(
      expect.objectContaining({ op: "T", text: index ? "parallel" : "edge" })
    );
  }
});

test("DOT contains each laid-out edge once with spline and label geometry", async () => {
  const result = parseDot(await render(source, "dot"));
  const edges = result.statements.filter((statement) => statement.kind === "edge");
  expect(edges).toHaveLength(2);
  for (const edge of edges) {
    expect(edge.attributes.pos).toMatch(/^e,[\d., -]+$/u);
    expect(edge.attributes.lp?.split(",").map(Number).every(Number.isFinite)).toBe(true);
    expect(edge.attributes.pos!.split(" ").length).toBeGreaterThan(4);
  }
  const graph = result.statements.find(
    (statement) => statement.kind === "attributes" && statement.target === "graph"
  );
  expect(graph).toMatchObject({
    attributes: { lp: expect.any(String), lwidth: expect.any(String), lheight: expect.any(String) }
  });
  const roundtrip = JSON.parse(await render(await render(source, "dot"), "json"));
  expect(roundtrip.objects.map((object: any) => object.name)).toEqual(["cluster_group", "a", "b"]);
  expect(roundtrip.edges).toHaveLength(2);
});

test("canonical and plain output retain their neighboring contracts", async () => {
  expect(parseDot(await render(source, "canon"))).toEqual(parseDot(source));
  const plain = await render("graph { a -- b }", "plain");
  expect(plain).toMatch(/^graph 1 /u);
  expect(plain).toContain('edge "a" "b"');
  expect(plain).toMatch(/\nstop\n$/u);
});

test("dot command publishes JSON to virtual files and preserves files on budget failure", async () => {
  const fs = createMemoryFuseFileSystem();
  const chunks: Uint8Array[] = [];
  let stderr = "";
  const context = {
    command: "dot",
    args: createCommandArguments(["-Tjson", "-o", "/graph.json"]).args,
    cwd: "/",
    env: {},
    fs,
    signal: new AbortController().signal,
    stdin: toByteSource(source),
    stdout: {
      async write(bytes: Uint8Array) {
        chunks.push(bytes);
      }
    },
    stderr: {
      async write(bytes: Uint8Array) {
        stderr += new TextDecoder().decode(bytes);
      }
    }
  };
  expect(await layoutCommand("dot", {}).execute(context)).toMatchObject({ exitCode: 0 });
  expect(stderr).toBe("");
  expect(chunks).toEqual([]);
  expect(
    JSON.parse(new TextDecoder().decode(await readFuseFile(fs, "/graph.json"))).objects
  ).toHaveLength(3);
  await writeFuseFile(fs, "/graph.json", new TextEncoder().encode("keep"));
  expect(
    await layoutCommand("dot", { limits: { maxOutputBytes: 20 } }).execute({
      ...context,
      stdin: toByteSource(source)
    })
  ).toMatchObject({ exitCode: 1 });
  expect(stderr).toContain("output byte limit");
  expect(new TextDecoder().decode(await readFuseFile(fs, "/graph.json"))).toBe("keep");
});

test.each(["dot", "neato"])(
  "%s keeps undirected edges, hidden objects, ports and UTF-8 labels",
  async (engine) => {
    const input =
      'graph { a [shape=record,label="<p> café | Ω"]; b [style=invis]; a:p -- b [dir=both,label="東京",arrowtail=none]; b -- b [style=invis]; }';
    const result = JSON.parse(await render(input, "json", engine));
    expect(result).toMatchObject({ directed: false, _subgraph_cnt: 0 });
    expect(result.objects.map((node: any) => node.name)).toEqual(["a", "b"]);
    expect(result.objects[1]).not.toHaveProperty("_draw_");
    expect(result.edges[0]).toMatchObject({ tail: 0, head: 1, tailport: "p", label: "東京" });
    expect(result.edges[0]._ldraw_).toContainEqual(
      expect.objectContaining({ op: "T", text: "東京" })
    );
    expect(result.edges[0]).toHaveProperty("_hdraw_");
    expect(result.edges[0]).not.toHaveProperty("_tdraw_");
    expect(result.edges[1]).not.toHaveProperty("_draw_");
    expect(result.edges[1]).not.toHaveProperty("_hdraw_");
    const undirected = JSON.parse(await render("graph { a -- b }", "json", engine));
    expect(undirected.edges[0]).not.toHaveProperty("_hdraw_");
    expect(undirected.edges[0].pos.startsWith("e,")).toBe(false);
  }
);

test("nested subgraphs, expanded chains and strict edges retain identity and membership", async () => {
  const input =
    'strict digraph { subgraph cluster_outer { subgraph cluster_inner { a -> b; } subgraph peers { rank=same; c; d; } {a;b} -> {c;d} -> e; } a -> b [label="updated"]; }';
  const result = JSON.parse(await render(input, "json"));
  expect(result._subgraph_cnt).toBe(5);
  expect(result.objects.slice(0, 3).map((object: any) => object.name)).toEqual([
    "cluster_outer",
    "cluster_inner",
    "peers"
  ]);
  expect(result.objects[0]).toMatchObject({
    _gvid: 0,
    subgraphs: [1, 2, 3, 4],
    nodes: [5, 6, 7, 8, 9],
    edges: [0, 1, 2, 3, 4, 5, 6]
  });
  expect(result.objects[1]).toMatchObject({ nodes: [5, 6], edges: [0] });
  expect(result.edges).toHaveLength(7);
  expect(result.edges[0]).toMatchObject({ _gvid: 0, tail: 5, head: 6, label: "updated" });
  const roundtrip = JSON.parse(await render(await render(input, "dot"), "json"));
  expect(roundtrip.edges.map((edge: any) => [edge.tail, edge.head, edge.label])).toEqual(
    result.edges.map((edge: any) => [edge.tail, edge.head, edge.label])
  );
  expect(roundtrip.objects.slice(0, 5).map((scope: any) => [scope.nodes, scope.edges])).toEqual(
    result.objects.slice(0, 5).map((scope: any) => [scope.nodes, scope.edges])
  );
});

test.each(["true", "line", "ortho", "none"])(
  "%s routes expose valid spline positions matching JSON curves",
  async (splines) => {
    const input = `digraph { splines=${splines}; a -> a; a -> b [dir=back]; b -> a [dir=none]; }`;
    const result = JSON.parse(await render(input, "json"));
    for (const edge of result.edges) {
      if (splines === "none") {
        expect(edge).not.toHaveProperty("pos");
        expect(edge).not.toHaveProperty("_draw_");
        continue;
      }
      const points = edge.pos
        .split(" ")
        .filter((value: string) => !value.startsWith("e,") && !value.startsWith("s,"))
        .map((value: string) => value.split(",").map(Number));
      expect(points.length % 3).toBe(1);
      expect(points.flat().every(Number.isFinite)).toBe(true);
      const curve = edge._draw_.find((operation: any) => operation.op === "b");
      if (curve) expect(points).toEqual(curve.points);
    }
    if (splines !== "none") {
      expect(result.edges[1]).toHaveProperty("_tdraw_");
      expect(result.edges[1]).not.toHaveProperty("_hdraw_");
      expect(result.edges[2]).not.toHaveProperty("_hdraw_");
    }
  }
);

test("empty graphs have a Graphviz header without internal layout fields", async () => {
  const result = JSON.parse(await render("digraph {}", "json"));
  expect(result).toMatchObject({
    name: "%3",
    directed: true,
    strict: false,
    _subgraph_cnt: 0,
    bb: expect.any(String)
  });
  expect(result).not.toHaveProperty("objects");
  expect(result).not.toHaveProperty("edges");
});

test("filled compound curves stay connected in Graphviz drawing operations", async () => {
  const result = JSON.parse(await render("digraph { a [shape=cylinder,style=filled]; }", "json"));
  const curves = result.objects[0]._draw_.filter((operation: any) => operation.op === "B");
  expect(curves).toHaveLength(2);
  expect(curves[0].points.at(-1)).toEqual(curves[0].points[0]);
  for (const curve of curves) expect(curve.points.length % 3).toBe(1);
});
