import * as graphviz from "@poe-code/graphviz-ast";
import { afterEach, expect, test, vi } from "vitest";
import { renderGraph, settings } from "./index.js";

const triangle = "a -- b; b -- c; c -- a";
async function positions(attributes: string, layout = "dot", defaults = {}) {
  const bytes = await renderGraph(
    `graph { ${attributes}; ${triangle} }`, "json", layout, defaults, settings({})
  );
  return JSON.parse(new TextDecoder().decode(bytes)).objects.map(
    (node: { pos: string }) => node.pos
  );
}

vi.mock("@poe-code/graphviz-ast", { spy: true });
afterEach(() => vi.clearAllMocks());

// https://graphviz.org/docs/attrs/layout/: graph layout overrides -K and the executable name.
test.each([
  ["layout=neato", "dot", {}, "neato"],
  ["graph [layout=neato]", "dot", {}, "neato"],
  ["layout=dot", "neato", {}, "dot"],
  ["layout=dot; graph [layout=neato]", "dot", {}, "neato"],
  ["layout=neato; graph [layout=dot]", "neato", {}, "dot"],
  ["", "dot", { graph: { layout: "neato" } }, "neato"],
  ["layout=dot", "neato", { graph: { layout: "neato" } }, "dot"],
  ['layout=""', "neato", {}, "neato"]
])("selects root layout from %s with %s", async (attributes, layout, defaults, expected) => {
  expect(await positions(attributes, layout, defaults)).toEqual(await positions("", expected));
});

test("subgraph layout does not select the root engine", async () => {
  expect(await positions("subgraph cluster_x { layout=neato; a }")).toEqual(
    await positions("subgraph cluster_x { a }"));
});

test("neato geometry differs from the default layered layout", async () => {
  expect(await positions("layout=neato")).not.toEqual(await positions(""));
});

test("rejects an unsupported graph layout before allocating geometry", async () => {
  const layout = graphviz.layoutGraph;
  await expect(positions("layout=unknown")).rejects.toThrow("unsupported layout: unknown");
  expect(layout).not.toHaveBeenCalled();
});

test.each(["dot", "neato"])("admits selected neato work before geometry with %s", async (fallback) => {
  const layout = graphviz.layoutGraph;
  await expect(positions("layout=neato; maxiter=1000000000", fallback)).rejects.toThrow(
    "graph layout cost limit exceeded"
  );
  expect(layout).not.toHaveBeenCalled();
});

test("charges neato work together with graph admission", async () => {
  const layout = graphviz.layoutGraph;
  // Four statements and three edges cost 256; three-node neato costs 1,962.
  await expect(renderGraph(`graph { layout=neato; ${triangle} }`, "json", "dot", {},
    settings({ limits: { maxLayoutCost: 2000 } }))).rejects.toThrow("graph layout cost limit exceeded");
  expect(layout).not.toHaveBeenCalled();
});

test.each(["canon", "dot_json", "xdot_json"])("%s does not charge unused spring work", async (format) => {
  await expect(renderGraph(`graph { layout=neato; maxiter=1000000000; ${triangle} }`,
    format, "dot", {}, settings({}))).resolves.toBeInstanceOf(Uint8Array);
});

test("graph-selected neato retains supplied positions without charging unused iterations", async () => {
  const source = 'graph { layout=neato; maxiter=1000000000; a [pos="0,0"]; b [pos="100,0"]; a -- b }';
  const bytes = await renderGraph(source, "json", "dot", {}, settings({}), undefined, false, 2);
  const nodes = JSON.parse(new TextDecoder().decode(bytes)).objects;
  expect(Number(nodes[1].pos.split(",")[0]) - Number(nodes[0].pos.split(",")[0])).toBeCloseTo(100, 8);
});
