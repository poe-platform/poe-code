import { expect, test } from "vitest";
import { htmlIds, labelSize, layoutGraph, parseDot } from "./index.js";

test("label measurements use the renderer's font and multiline metrics", () => {
  const size = labelSize({ label: "long chart label" });
  expect(size.width).toBeCloseTo(91.784, 3);
  expect(size.height).toBe(16.8);
  expect(labelSize({ label: "iii\\lWWW\\r", fontname: "Courier", fontsize: "20" }))
    .toEqual({ width: 36, height: 48 });
  expect(labelSize({})).toEqual({ width: 0, height: 0 });
});

test("HTML labels retain their table bounds and literal tags stay plain text", () => {
  const label = "<<TABLE><TR><TD>wide label</TD></TR></TABLE>>";
  const graph = layoutGraph(parseDot(`digraph { a -> b [label=${label}] }`));
  expect(labelSize(graph.edges[0]!.attributes)).toEqual(
    labelSize({ label, [htmlIds]: { label } })
  );
  expect(labelSize(graph.edges[0]!.attributes)).not.toEqual(labelSize({ label }));
});
