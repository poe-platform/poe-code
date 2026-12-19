import { expect, test } from "vitest";
import { parseDot, serializeDot } from "./index.js";

test.each(["tooltip", "headtooltip", "tailtooltip", "labeltooltip", "edgetooltip"])(
  "%s retains escape pairs for rendering and DOT round trips",
  (attribute) => {
    const tooltip = String.raw`\N \\N \\q \n \\n \\`;
    const graph = parseDot(`digraph { a [${attribute}="${tooltip}"] }`);
    const node = graph.statements[0]!;
    expect(node.kind).toBe("node");
    if (node.kind !== "node") throw new Error("expected a node");
    expect(node.attributes[attribute]).toBe(tooltip);
    expect(parseDot(serializeDot(graph))).toEqual(graph);
  }
);
