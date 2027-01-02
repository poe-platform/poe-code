import { expect, test } from "vitest";
import { buildGeometry, evaluateScad } from "./index.js";
import { regionArea } from "./regions.js";

// Areas recorded from unit-height OFF exports in OpenSCAD 2027.01.01.
test.each([
  ["dense circles", "minkowski(){circle(5,$fn=180);circle(1,$fn=180);}", 113.07436931726394],
  ["rotated ellipse", "minkowski(){rotate(37)scale([3,1])circle(1,$fn=90);circle(2,$fn=120);}", 48.69885411474833],
  ["opposing parallel edges", "minkowski(){translate([2,3])polygon([[3,2],[0,2],[0,0],[3,0]]);mirror([1,0])polygon([[0,0],[2,0],[3,1],[2,2],[0,2]]);}", 23],
  ["slabs and corners", "minkowski(){polygon([[0,0],[4,0],[3,1],[2,3],[0,3],[1,1]]);rotate(17)circle(1,$fn=9);}", 22.819997160811422]
] as const)("bounds planar Minkowski work for %s", async (_name, source, area) => {
  const geometry = await buildGeometry((await evaluateScad(source)).scene, { maxOperations: 100_000, maxVertices: 15_000 });
  if (geometry?.dimension !== 2) throw new Error("Expected a region");
  expect(geometry.contours).toHaveLength(1);
  expect(regionArea(geometry.contours[0]!)).toBeCloseTo(area, 6);
});
