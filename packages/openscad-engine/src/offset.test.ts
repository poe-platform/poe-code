import { expect, test } from "vitest";
import { buildGeometry, evaluateScad, meshVolume } from "./index.js";
import { regionArea } from "./regions.js";
import reference from "./offset.native.json" with { type: "json" };

// Native OpenSCAD 2026.11-RC1 SVG contours, including its decimal rounding.
test.each(reference)("follows edge normals when rounding $source", async ({ source, contour }) => {
  const region = await buildGeometry((await evaluateScad(source)).scene);
  if (region?.dimension !== 2) throw new Error("Expected an offset region");
  expect(region.contours).toHaveLength(1);
  const actual = region.contours[0]!;
  expect(actual).toHaveLength(contour.length);
  for (const [x, y] of contour) expect(Math.min(...actual.map(([a, b]) => Math.hypot(a - x!, b - y!)))).toBeLessThan(0.00001);
  expect(regionArea(actual)).toBeGreaterThan(0);
});

test("admits rounded offset vertices before allocating a large corner arc", async () => {
  const scene = (await evaluateScad("offset(r=1,$fn=1e10)square(2);")).scene;
  await expect(buildGeometry(scene, { maxVertices: 1000, maxOperations: 1000 })).rejects.toThrow("geometry vertex limit");
});

test("unites expanded convex islands when their offsets overlap", async () => {
  const region = await buildGeometry((await evaluateScad("offset(delta=1){square(1);translate([2,0])square(1);}")).scene);
  if (region?.dimension !== 2) throw new Error("Expected an offset region");
  expect(region.contours).toHaveLength(1);
  expect(regionArea(region.contours[0]!)).toBe(15);
});

test("bounds rounded offset work along a concave curved boundary", async () => {
  const { scene } = await evaluateScad(`
    $fn=100;
    linear_extrude(1) offset(r=2) difference() {
      circle(10);
      translate([8,0]) circle(6);
    }
  `);
  const mesh = await buildGeometry(scene, { maxOperations: 350_000 });
  if (mesh?.dimension !== 3) throw new Error("Expected an extruded crescent");
  // Recorded native OpenSCAD 2027.01.01 OFF volume.
  expect(meshVolume(mesh)).toBeCloseTo(391.2568175310181, 6);
});
