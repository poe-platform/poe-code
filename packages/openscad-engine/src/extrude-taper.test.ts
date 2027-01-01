import { expect, test } from "vitest";
import { buildGeometry, evaluateScad, meshVolume } from "./index.js";
import { cross, subtract } from "./mesh.js";
import native from "./extrude-taper.native.json" with { type: "json" };

test.each(native.cases)("matches automatic taper slices: $name", async reference => {
  const mesh = await buildGeometry((await evaluateScad(reference.source)).scene);
  if (mesh?.dimension !== 3) throw new Error("Expected a solid");
  expect(new Set(mesh.vertices.map(point => point[2])).size - 1).toBe(reference.slices);
  // Native OFF rounds coordinates to six significant digits, including
  // translated profiles whose small dimensions lose relative precision.
  expect(Math.abs(meshVolume(mesh) / reference.volume - 1)).toBeLessThan(1e-5);
  let area = 0;
  for (const face of mesh.faces) {
    const a = mesh.vertices[face.vertices[0]!]!;
    for (let i = 1; i + 1 < face.vertices.length; i++) {
      const b = mesh.vertices[face.vertices[i]!]!, c = mesh.vertices[face.vertices[i + 1]!]!;
      area += Math.hypot(...cross(subtract(b, a), subtract(c, a))) / 2;
    }
  }
  expect(Math.abs(area / reference.area - 1)).toBeLessThan(1e-5);
});
