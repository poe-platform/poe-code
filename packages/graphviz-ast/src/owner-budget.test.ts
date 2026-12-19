import { expect, test } from "vitest";
import { layoutGraph, parseDot, renderSvg } from "./index.js";
import { assignCoordinates, assignRanks, feedbackOrder, minimizeCrossings, type Arc, type Vertex } from "./layered.js";

test.each(['"' + 'x'.repeat(8192) + '"', 'x'.repeat(8192), '/*' + 'x'.repeat(8192) + '*/ a'])("checks the owner inside long DOT tokens", token => {
  const reason = new Error("stop parsing");
  let calls = 0;
  expect(() => parseDot(`digraph { ${token} }`, { checkBudget() { if (++calls === 3) throw reason; } })).toThrow(reason);
  expect(calls).toBe(3);
});

test("stops before resolving the rest of the graph", () => {
  const graph = parseDot("digraph { a; b; c; d }");
  const reason = new Error("stop layout");
  Object.defineProperty(graph.statements[3], "kind", { get() { throw new Error("read past refusal"); } });
  let calls = 0;
  expect(() => layoutGraph(graph, { checkBudget() { if (++calls === 3) throw reason; } })).toThrow(reason);
});

test("stops before rendering the rest of the nodes", () => {
  const graph = layoutGraph(parseDot("digraph { a; b; c; d }"));
  const reason = new Error("stop rendering");
  Object.defineProperty(graph.nodes[3], "attributes", { get() { throw new Error("read past refusal"); } });
  let calls = 0;
  expect(() => renderSvg(graph, undefined, () => { if (++calls === 3) throw reason; })).toThrow(reason);
});

test.each(["feedback", "ranks", "crossings", "coordinates"])("checks within %s work", stage => {
  const arcs: Arc[] = [{ from: 0, to: 3, minlen: 1, weight: 1 }, { from: 1, to: 2, minlen: 1, weight: 1 }];
  const vertices: Vertex[] = [0, 0, 1, 1].map((rank, i) => ({ rank, order: i % 2, width: 10, height: 10, x: 0, y: 0 }));
  const layers = [[0, 1], [2, 3]];
  const reason = new Error("stop layered layout");
  let calls = 0;
  const check = () => { if (++calls === 2) throw reason; };
  expect(() => {
    if (stage === "feedback") feedbackOrder(4, arcs, check);
    else if (stage === "ranks") assignRanks(4, arcs, [0, 1, 2, 3], check);
    else if (stage === "crossings") minimizeCrossings(layers, vertices, arcs, check);
    else assignCoordinates(layers, vertices, arcs, 10, 10, check);
  }).toThrow(reason);
  expect(calls).toBe(2);
});
