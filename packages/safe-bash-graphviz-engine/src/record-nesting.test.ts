import { expect, test } from "vitest";
import { renderGraph, settings } from "./index.js";

test("the pinned AST bounds record nesting before rendering", async () => {
  const source = (depth: number) =>
    `digraph { a [shape=record,label="${"{".repeat(depth)}x${"}".repeat(depth)}"] }`;
  const output = await renderGraph(source(256), "svg", "dot", {}, settings({}));
  expect(new TextDecoder().decode(output)).toContain(">x</text>");
  await expect(renderGraph(source(257), "svg", "dot", {}, settings({}))).rejects.toThrow(
    new SyntaxError("Record nesting exceeds 256")
  );
});
