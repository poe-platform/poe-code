import { expect, test } from "vitest";
import { buildGeometry, evaluateScad } from "./index.js";
import { regionArea } from "./regions.js";

test("bounds the union work for a detailed concave planar Minkowski sum", async () => {
  const source = "minkowski(){polygon([for(i=[0:71])let(r=i%2?5:10)[r*cos(i*5),r*sin(i*5)]]);square(1,center=true);}";
  const region = await buildGeometry((await evaluateScad(source)).scene, { maxOperations: 800_000 });
  if (region?.dimension !== 2) throw new Error("Expected a planar region");
  // Recorded native OpenSCAD area from a unit-height binary STL extrusion.
  expect(region.contours.reduce((area, contour) => area + regionArea(contour), 0)).toBeCloseTo(321.4152336022226, 4);
  expect(region.contours).toHaveLength(1);
});
