import { expect, test } from "vitest";
import { buildGeometry, evaluateScad, meshBounds, meshVolume } from "./index.js";
import native from "./negative-extrusion.native.json" with { type: "json" };

test.each(native)("matches native negative extrusion scale=$scale twist=$twist slices=$slices segments=$segments center=$center hole=$hole", async row => {
  const evaluation = await evaluateScad(row.source);
  const mesh = await buildGeometry(evaluation.scene);
  if (mesh?.dimension !== 3 || !mesh.faces.length) throw new Error("Expected nonempty solid");
  expect(Math.abs(meshVolume(mesh) - row.volume) / row.volume).toBeLessThan(1e-6);
  let area = 0;
  for (const face of mesh.faces) {
    const origin = mesh.vertices[face.vertices[0]!]!;
    for (let i = 1; i + 1 < face.vertices.length; i++) {
      const b = mesh.vertices[face.vertices[i]!]!.map((n, axis) => n - origin[axis]!);
      const c = mesh.vertices[face.vertices[i + 1]!]!.map((n, axis) => n - origin[axis]!);
      area += Math.hypot(b[1]! * c[2]! - b[2]! * c[1]!, b[2]! * c[0]! - b[0]! * c[2]!, b[0]! * c[1]! - b[1]! * c[0]!) / 2;
    }
  }
  expect(Math.abs(area - row.area) / row.area).toBeLessThan(1e-6);
  const bounds = meshBounds(mesh);
  for (const axis of [0, 1, 2]) {
    expect(bounds.min[axis]).toBeCloseTo(row.bounds.min[axis]!, 5);
    expect(bounds.max[axis]).toBeCloseTo(row.bounds.max[axis]!, 5);
  }
});
