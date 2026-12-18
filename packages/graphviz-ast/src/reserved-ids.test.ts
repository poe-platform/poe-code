import { describe, expect, it } from "vitest";
import { parseDot, serializeDot } from "./dot.js";

const positions = [
  ["graph name", (id: string) => `digraph ${id} {}`],
  ["node", (id: string) => `digraph { ${id} }`],
  ["subgraph name", (id: string) => `digraph { subgraph ${id} {} }`],
  ["attribute key", (id: string) => `digraph { a [${id}=value] }`],
  ["attribute value", (id: string) => `digraph { a [label=${id}] }`],
  ["assignment key", (id: string) => `digraph { ${id}=value }`],
  ["assignment value", (id: string) => `digraph { label=${id} }`],
  ["edge tail", (id: string) => `digraph { ${id} -> a }`],
  ["edge head", (id: string) => `digraph { a -> ${id} }`],
  ["port", (id: string) => `digraph { a:${id} -> b }`]
] as const;

describe.each(["graph", "node", "edge", "subgraph", "strict", "digraph", "NoDe"])(
  "reserved ID %s",
  (word) => {
    it.each(positions)("rejects bare keywords as %s and preserves quoted IDs", (_name, source) => {
      expect(() => parseDot(source(word))).toThrow(SyntaxError);
      const graph = parseDot(source(`"${word}"`));
      expect(parseDot(serializeDot(graph))).toEqual(graph);
    });
  }
);

it("preserves case-insensitive keyword statements and ordinary ID prefixes", () => {
  const graph = parseDot(`StRiCt DiGrApH demo {
    GrApH [label="graph"]; NoDe [shape=box]; EdGe [color=red];
    SuBgRaPh cluster_a { node1 -> edge2 }
  }`);
  expect(graph).toMatchObject({
    strict: true,
    directed: true,
    statements: [
      { kind: "attributes", target: "graph", attributes: { label: "graph" } },
      { kind: "attributes", target: "node", attributes: { shape: "box" } },
      { kind: "attributes", target: "edge", attributes: { color: "red" } },
      { kind: "subgraph", id: "cluster_a" }
    ]
  });
  expect(parseDot(serializeDot(graph))).toEqual(graph);
  expect(parseDot("StRiCt GrApH { a -- b }")).toMatchObject({ strict: true, directed: false });
  expect(parseDot('digraph { "no" + "de"; <node> }').statements).toMatchObject([
    { kind: "node", node: { id: "node" }, attributes: {} },
    { kind: "node", node: { id: "<node>" }, attributes: {} }
  ]);
});
