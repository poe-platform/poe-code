import { expect, test } from "vitest";
import { buildGeometry, evaluateScad, meshBounds, meshVolume } from "./index.js";
import native from "./collapsed-solids.native.json" with { type: "json" };

// OpenSCAD 2026.11-RC1 keeps flat raw meshes and hull/Minkowski points, but
// removes their zero-volume components when converting Boolean operands.
test.each(native)("matches native collapsed geometry: $source", async row => {
  const mesh = await buildGeometry((await evaluateScad(row.source)).scene);
  if (row.empty) {
    expect(mesh?.dimension === 3 ? mesh.faces.length : 0).toBe(0);
    return;
  }
  if (mesh?.dimension !== 3 || !row.bounds || row.volume === undefined) throw new Error("Expected mesh");
  expect(meshVolume(mesh)).toBeCloseTo(row.volume, 6);
  for (const axis of [0, 1, 2]) {
    const bounds = meshBounds(mesh);
    expect(bounds.min[axis]).toBeCloseTo(row.bounds.min[axis]!, 5);
    expect(bounds.max[axis]).toBeCloseTo(row.bounds.max[axis]!, 5);
  }
});

test("retains small nonzero affine volume when an unscaled determinant underflows", async () => {
  const mesh = await buildGeometry((await evaluateScad("scale(1e-120)cube();translate([2,0,0])cube();")).scene);
  if (mesh?.dimension !== 3) throw new Error("Expected solid");
  expect(meshBounds(mesh).min).toEqual([0, 0, 0]);
  expect(meshBounds(mesh).max).toEqual([3, 1, 1]);
});

test("drops exactly dependent columns despite roundoff in a normalized determinant", async () => {
  // Native backends retain different zero-volume fragments for this skew
  // matrix. The exact dependent rows enclose no material to union.
  const source = "union(){cube();translate([10,0,0])multmatrix([[1,1,2,0],[2,1,3,0],[3,2,5,0]])cube();}";
  const mesh = await buildGeometry((await evaluateScad(source)).scene);
  if (mesh?.dimension !== 3) throw new Error("Expected solid");
  expect(meshVolume(mesh)).toBeCloseTo(1, 12);
  expect(meshBounds(mesh)).toEqual({ min: [0, 0, 0], max: [1, 1, 1] });
});
