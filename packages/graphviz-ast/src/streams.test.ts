import { expect, test } from "vitest";
import { parseDot, parseDotGraphs, serializeDot } from "./index.js";

test("parses consecutive graphs without sharing graph type or defaults", () => {
  const sources = [
    'strict digraph first { node [color=red]; subgraph cluster_a { a [label="} graph {", tooltip=<<B>{}</B>>]; } a -> b; }',
    "graph second { a -- b; }",
    "digraph {}"
  ];
  const graphs = [...parseDotGraphs(sources.join("\n/* } graph fake {} */\n"))];
  expect(graphs).toEqual(sources.map(parseDot));
  expect(graphs.map((graph) => serializeDot(graph))).toEqual(
    sources.map((source) => serializeDot(parseDot(source)))
  );
});

test("keeps the single-graph parser strict and accepts empty graph streams", () => {
  expect(() => parseDot("digraph {} graph {}")).toThrow(SyntaxError);
  expect(() => parseDot("")).toThrow(SyntaxError);
  expect([...parseDotGraphs(" // no graphs\n /* empty */")]).toEqual([]);
});

test.each(["digraph {} junk", "digraph {} graph { a -> b }", "graph {} digraph {"])(
  "rejects malformed later input: %s",
  (source) => {
    expect(() => [...parseDotGraphs(source)]).toThrow(SyntaxError);
  }
);
