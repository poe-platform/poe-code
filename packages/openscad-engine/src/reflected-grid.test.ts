import { expect, test } from "vitest";
import { buildGeometry, evaluateScad, meshVolume } from "./index.js";

// OpenSCAD 2026.11-RC1 SVG exports, magnified after reflection by 1e9,
// put the reflected boundary at x=0. Without reflection it stays at x=1.
test.each(["mirror([0,1])", "scale([1,-1])", "rotate([180,0,0])", "multmatrix([[1,0,0,0],[0,-1,0,0],[0,0,1,0],[0,0,0,1]])"])("normalizes planar coordinates after %s", async transform => {
  const region = await buildGeometry((await evaluateScad(`${transform}translate([1e-9,0])square([1,2]);`)).scene);
  if (region?.dimension !== 2) throw new Error("Expected a region");
  expect(Math.min(...region.contours.flat().map(point => point[0]))).toBe(0);
});

test.each(["", "scale([-1,-1])", "mirror([0,0,1])"])("preserves off-grid coordinates for planar orientation: %s", async transform => {
  const region = await buildGeometry((await evaluateScad(`${transform}translate([1e-9,0])square([1,2]);`)).scene);
  if (region?.dimension !== 2) throw new Error("Expected a region");
  expect(region.contours.flat().some(point => Math.abs(point[0]) === 1e-9)).toBe(true);
});

test.each(["square([2,3]);", "polygon([[0,0],[2,0],[2,3],[0,3]]);"])("checks the revolution axis after reflected normalization: %s", async profile => {
  const diagnostics: string[] = [];
  const mesh = await buildGeometry((await evaluateScad(`rotate_extrude($fn=12)mirror([1,0])translate([-1e-9,0])${profile}`)).scene,
    { onDiagnostic: diagnostic => diagnostics.push(diagnostic.message) });
  if (mesh?.dimension !== 3) throw new Error("Expected a mesh");
  expect(diagnostics).toEqual([]);
  expect(meshVolume(mesh)).toBeCloseTo(36, 8);
});

test("removes a shared wall after a reflected rounded profile meets a box", async () => {
  const mesh = await buildGeometry((await evaluateScad(`union(){
    translate([-1,-2,0])cube([1,4,1]);
    linear_extrude(1)mirror([0,1])translate([9.59325,0])
      polygon([[-9.59325,0],[1-9.59325,0],[1-9.59325,2],[-9.59325,2]]);
  }`)).scene);
  if (mesh?.dimension !== 3) throw new Error("Expected a mesh");
  expect(meshVolume(mesh)).toBeCloseTo(6, 8);
  // Both sides of the old internal wall lay on x≈0, with area 2 each.
  for (const face of mesh.faces) {
    const points = face.vertices.map(index => mesh.vertices[index]!);
    if (points.every(point => Math.abs(point[0]) < 1e-8)) {
      expect(Math.min(...points.map(point => point[1]))).toBeGreaterThanOrEqual(0);
    }
  }
});
