import { expect, test } from "vitest";
import { renderGraph, settings } from "./index.js";

test("the pinned AST keeps quoted punctuation as node IDs", async () => {
  const output = await renderGraph(
    'digraph { a "->" b; "{" -> b }',
    "dot_json",
    "dot",
    {},
    settings({})
  );
  expect(JSON.parse(new TextDecoder().decode(output))).toMatchObject({
    objects: [{ name: "a" }, { name: "->" }, { name: "b" }, { name: "{" }],
    edges: [{ tail: 3, head: 2 }]
  });
});
