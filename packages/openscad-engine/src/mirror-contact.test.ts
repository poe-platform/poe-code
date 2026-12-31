import { expect, test } from "vitest";
import { buildGeometry, evaluateScad, meshVolume, meshBounds, type Mesh } from "./index.js";

function area(mesh: Mesh): number {
  let result = 0;
  for (const face of mesh.faces) {
    const origin = mesh.vertices[face.vertices[0]!]!, sum = [0, 0, 0];
    for (let i = 1; i + 1 < face.vertices.length; i++) {
      const b = mesh.vertices[face.vertices[i]!]!.map((n, axis) => n - origin[axis]!);
      const c = mesh.vertices[face.vertices[i + 1]!]!.map((n, axis) => n - origin[axis]!);
      sum[0]! += b[1]! * c[2]! - b[2]! * c[1]!;
      sum[1]! += b[2]! * c[0]! - b[0]! * c[2]!;
      sum[2]! += b[0]! * c[1]! - b[1]! * c[0]!;
    }
    result += Math.hypot(...sum) / 2;
  }
  return result;
}

// OpenSCAD 2026.11-RC1 CGAL and Manifold both produce one rectangular
// solid: volume 2, surface area 10, with no internal touching faces.
test.each([
  { normal: [1,1,0], translation: [2,1,0], max: [2,1,1] },
  { normal: [1,0,1], translation: [2,0,1], max: [2,1,1] },
  { normal: [0,1,1], translation: [0,2,1], max: [1,2,1] },
  { normal: [1,-1,0], translation: [1,0,0], max: [2,1,1] }
])("removes the shared face after diagonal mirror $normal", async ({ normal, translation, max }) => {
  for (const scale of [1, 3, 1e-200, 1e200]) {
    const source = `cube();translate(${JSON.stringify(translation)})mirror(${JSON.stringify(normal.map(n => n * scale))})cube();`;
    const mesh = await buildGeometry((await evaluateScad(source)).scene);
    if (mesh?.dimension !== 3) throw new Error("Expected solid");
    expect(meshBounds(mesh)).toEqual({ min: [0,0,0], max });
    expect(meshVolume(mesh)).toBeCloseTo(2, 12);
    expect(area(mesh)).toBeCloseTo(10, 12);
  }
});

test("retains deliberate positive gaps between otherwise adjacent cubes", async () => {
  for (const gap of [2e-16, 1e-12, 1e-5]) {
    const mesh = await buildGeometry((await evaluateScad(`cube();translate([1+${gap},0,0])cube();`)).scene);
    if (mesh?.dimension !== 3) throw new Error("Expected solids");
    expect(meshVolume(mesh)).toBeCloseTo(2, 12);
    expect(area(mesh)).toBeCloseTo(12, 12);
  }
});

test("zero mirror vectors preserve the original geometry", async () => {
  const mesh = await buildGeometry((await evaluateScad('mirror([0,0,0])cube([2,3,4]);')).scene);
  if (mesh?.dimension !== 3) throw new Error("Expected solid");
  expect(meshBounds(mesh)).toEqual({ min: [0,0,0], max: [2,3,4] });
  expect(meshVolume(mesh)).toBe(24);
});
