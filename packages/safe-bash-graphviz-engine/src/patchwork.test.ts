import { expect, test } from "vitest";
import { renderGraph, settings } from "./index.js";

const source = 'digraph G { node [shape=box,fixedsize=true,width=1,height=.5,label=""]; a -> b; b -> c; }';

test.each(["json", "json0", "dot", "xdot", "svg", "plain", "ps", "cmapx"])("renders patchwork as %s", async format => {
  const result = new TextDecoder().decode(await renderGraph(source, format, "patchwork", {}, settings({})));
  expect(result).not.toContain("NaN");
  if (format === "json" || format === "json0") {
    const graph = JSON.parse(result);
    // Recorded Graphviz 16.1.3 positions for the reported three-node chain.
    expect(graph.bb).toBe("0,0,54.773,54.773");
    expect(graph.objects.map((node: { pos: string }) => node.pos)).toEqual([
      "13.694,36.515", "41.08,36.515", "27.387,9.129"
    ]);
    expect(graph.edges).toEqual([{ _gvid: 0, tail: 0, head: 1 }, { _gvid: 1, tail: 1, head: 2 }]);
  } else if (format === "svg") expect(result).not.toContain('class="edge"');
  else expect(result.length).toBeGreaterThan(0);
});

test("graph-selected patchwork overrides the command, while input-only JSON keeps attributes", async () => {
  const selected = source.replace("digraph G {", "digraph G { layout=patchwork;");
  const defaults = { graph: { layout: "dot" } };
  expect(await renderGraph(selected, "json", "neato", defaults, settings({}))).toEqual(
    await renderGraph(selected, "json", "patchwork", {}, settings({})));
  const input = JSON.parse(new TextDecoder().decode(
    await renderGraph(source, "dot_json", "patchwork", {}, settings({}))));
  expect(input.objects[0].width).toBe("1");
  expect(input.objects[0].pos).toBeUndefined();
  const original = JSON.parse(new TextDecoder().decode(await renderGraph(
    'graph { layout=patchwork; a[shape=circle] }', "dot_json", "dot", {}, settings({}))));
  expect(original.layout).toBe("patchwork");
  expect(original.objects[0].shape).toBe("circle");
});

test("patchwork preserves edge attributes without synthesizing routes or label positions", async () => {
  const bytes = await renderGraph('digraph { a -> b [label="edge",color=red] }', "json", "patchwork", {}, settings({}));
  expect(JSON.parse(new TextDecoder().decode(bytes)).edges).toEqual([
    { _gvid: 0, tail: 0, head: 1, label: "edge", color: "red" }
  ]);
});
