import { expect, test } from "vitest";
import { layoutGraph, parseDot, renderSvg } from "./index.js";

test.each([
  {},
  {
    positions: [
      { x: 0, y: 0 },
      { x: 120, y: 80 }
    ]
  }
])("graph and edge text fit the canvas with options %j", (options) => {
  for (const target of ["graph", "edge"]) {
    const graph = layoutGraph(
      parseDot(`graph { ${target} [label="${"W".repeat(100)}",fontsize=20]; a -- b }`),
      options
    );
    // The renderer's recorded Times advance for W is 0.944 em.
    expect(graph.width).toBeGreaterThanOrEqual(100 * 20 * 0.944);
    expect(renderSvg(graph)).toContain('textLength="1888"');
  }
});
