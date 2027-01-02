import { expect, test } from "vitest";
import { buildGeometry, evaluateScad, meshBounds, meshVolume } from "./index.js";
import native from "./bsp-boundary-bounds.native.json" with { type: "json" };

test.each(native)("clips $name within a bounded budget", async ({ source, volume, bounds, maxOperations }) => {
  const mesh = await buildGeometry((await evaluateScad(source)).scene, { maxOperations });
  if (mesh?.dimension !== 3) throw new Error("Expected twisted walls");
  expect(Math.abs(meshVolume(mesh) / volume - 1)).toBeLessThan(1e-5);
  const actual = meshBounds(mesh);
  for (const key of ["min", "max"] as const) for (let axis = 0; axis < 3; axis++) expect(actual[key][axis]).toBeCloseTo(bounds[key][axis]!, 4);
  const edges = new Map<string, number>();
  for (const face of mesh.faces) for (let i = 0; i < face.vertices.length; i++) {
    const a = face.vertices[i]!, b = face.vertices[(i + 1) % face.vertices.length]!, key = `${Math.min(a, b)},${Math.max(a, b)}`;
    edges.set(key, (edges.get(key) ?? 0) + (a < b ? 1 : -1));
  }
  expect([...edges.values()].every(count => count === 0)).toBe(true);
});
