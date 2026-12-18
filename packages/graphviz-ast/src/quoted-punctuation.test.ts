import { expect, test } from "vitest";
import { layoutGraph, parseDot, serializeDot } from "./index.js";

test.each(["{", "}", "[", "]", "=", ":", ";", ",", "+", "->", "--"])(
  "keeps quoted punctuation %s as an ID",
  (value) => {
    const quoted = JSON.stringify(value);
    const graph = parseDot(`digraph ${quoted} {
      ${quoted}; subgraph ${quoted} { a -> ${quoted} -> b }
      c:${quoted} -> d [${quoted}=${quoted}]
    }`);
    expect(graph.id).toBe(value);
    expect(graph.statements).toMatchObject([
      { kind: "node", node: { id: value } },
      {
        kind: "subgraph",
        id: value,
        statements: [{ kind: "edge", endpoints: [{ id: "a" }, { id: value }, { id: "b" }] }]
      },
      {
        kind: "edge",
        endpoints: [{ id: "c", port: value }, { id: "d" }],
        attributes: { [value]: value }
      }
    ]);
    expect(parseDot(serializeDot(graph))).toEqual(graph);
  }
);

test.each(["->", "--"])("keeps adjacent quoted %s as a node instead of an edge", (operator) => {
  const graph = parseDot(`digraph { a "${operator}" b }`);
  const layout = layoutGraph(graph);
  expect(layout.nodes.map((node) => node.id)).toEqual(["a", operator, "b"]);
  expect(layout.edges).toHaveLength(0);
  expect(parseDot(serializeDot(graph))).toEqual(graph);
});

test.each([
  ["digraph", "->"],
  ["graph", "--"]
])("preserves real braces and edge operators in %s", (kind, operator) => {
  const graph = parseDot(`${kind} { { a } ${operator} { b }; c ${operator} d }`);
  expect(layoutGraph(graph).edges).toHaveLength(2);
  expect(parseDot(serializeDot(graph))).toEqual(graph);
  const wrongOperator = operator === "->" ? "--" : "->";
  expect(() => parseDot(`${kind} { a ${wrongOperator} b }`)).toThrow("Wrong edge operator");
});

test.each(["graph", "node", "edge"])("requires a real bracket after the %s keyword", (keyword) => {
  expect(() => parseDot(`digraph { ${keyword} "[" }`)).toThrow(SyntaxError);
});
