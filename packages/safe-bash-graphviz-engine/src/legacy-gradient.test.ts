import { expect, test } from "vitest";
import { layoutGraph, parseDot } from "@poe-code/graphviz-ast";
import { structuredOutput } from "./structured-output.js";
import { xdotAttributes } from "./xdot-input.js";

test.each(["filled", "radial"])("XDOT 1.2 keeps the first %s color instead of an SVG paint URL", style => {
  const ast = parseDot(`digraph { a[style=${style},fillcolor="red:blue",label=""] }`);
  const graph = layoutGraph(ast);
  const result = parseDot(structuredOutput(ast, graph, "xdot1.2"));
  const node = result.statements.find(statement => statement.kind === "node")!;
  expect(xdotAttributes(node.attributes)._draw_).toContainEqual({ op: "C", grad: "none", color: "#ff0000" });
  expect(node.attributes.fillcolor).toBe("red:blue");
  expect(graph.nodes[0]!.attributes.fillcolor).toBe("red:blue");
});
