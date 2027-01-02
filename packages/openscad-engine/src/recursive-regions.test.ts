import { expect, test } from "vitest";
import { buildGeometry, evaluateScad } from "./index.js";
import { regionArea } from "./regions.js";

test("builds recursively grouped planar islands without renormalizing unchanged contours", async () => {
  const scene = await evaluateScad(`
    module islands(i) {
      if (i < 40) {
        translate([3 * i, 0]) square(1);
        islands(i + 1);
      }
    }
    islands(0);
  `);
  const region = await buildGeometry(scene.scene, { maxOperations: 100_000, maxVertices: 40_000 });
  if (region?.dimension !== 2) throw new Error("Expected planar islands");
  expect(region.contours).toHaveLength(40);
  expect(region.contours.reduce((sum, contour) => sum + regionArea(contour), 0)).toBe(40);
});
