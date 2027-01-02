import { expect, test } from "vitest";
import { buildGeometry, evaluateScad, meshBounds, meshVolume } from "./index.js";
import { triangleCross } from "./mesh.js";
import native from "./planar-hulls.native.json" with { type: "json" };

// Recorded OpenSCAD 2026.11-RC1 OFF exports. Flat 3D hulls retain both
// sides for rendering/export, but contribute no volume to solid operations.
test.each(native)("preserves native planar hull behavior: $source", async row => {
  const mesh = await buildGeometry((await evaluateScad(row.source)).scene);
  if (row.empty) {
    expect(mesh?.dimension === 3 ? mesh.faces.length : 0).toBe(0);
    return;
  }
  if (mesh?.dimension !== 3 || !row.bounds) throw new Error("Expected planar hull or solid");
  expect(mesh.faces.length).toBeGreaterThan(0);
  expect(meshVolume(mesh)).toBeCloseTo(row.volume!, 8);
  let area = 0;
  for (const face of mesh.faces) for (let i = 1; i + 1 < face.vertices.length; i++) {
    area += Math.hypot(...triangleCross(mesh.vertices[face.vertices[0]!]!,
      mesh.vertices[face.vertices[i]!]!, mesh.vertices[face.vertices[i + 1]!]!)) / 2;
  }
  expect(area).toBeCloseTo(row.area!, 5);
  const bounds = meshBounds(mesh);
  for (const axis of [0, 1, 2]) {
    expect(bounds.min[axis]).toBeCloseTo(row.bounds.min[axis]!, 5);
    expect(bounds.max[axis]).toBeCloseTo(row.bounds.max[axis]!, 5);
  }
});
