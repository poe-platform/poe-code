import { expect, test } from "vitest";
import { buildGeometry, evaluateScad, meshBounds, meshVolume } from "./index.js";
import native from "./boolean-classifier.native.json" with { type: "json" };

// OpenSCAD 2026.11-RC1, Manifold. A curved cavity must not require rebuilding
// a quadratic boundary BSP when another Boolean operation uses the shell.
test.each(native)("classifies a hollow solid for $operation within its work budget", async row => {
  const mesh = await buildGeometry((await evaluateScad(row.source)).scene, { maxOperations: 2_000_000 });
  if (mesh?.dimension !== 3) throw new Error("Expected a solid");
  expect(Math.abs(meshVolume(mesh) - row.volume) / row.volume).toBeLessThan(1e-5);
  const bounds = meshBounds(mesh);
  for (let axis = 0; axis < 3; axis++) {
    expect(bounds.min[axis]).toBeCloseTo(row.bounds.min[axis]!, 4);
    expect(bounds.max[axis]).toBeCloseTo(row.bounds.max[axis]!, 4);
  }
  const edges = new Map<string, number>();
  for (const face of mesh.faces) for (let i = 0; i < face.vertices.length; i++) {
    const a = face.vertices[i]!, b = face.vertices[(i + 1) % face.vertices.length]!;
    const key = a < b ? `${a},${b}` : `${b},${a}`;
    edges.set(key, (edges.get(key) ?? 0) + (a < b ? 1 : -1));
  }
  expect([...edges.values()].every(value => value === 0)).toBe(true);
});
