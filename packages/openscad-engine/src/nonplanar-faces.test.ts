import { expect, test } from "vitest";
import { buildGeometry, evaluateScad, meshVolume } from "./index.js";
import native from "./nonplanar-faces.native.json" with { type: "json" };

test.each(native.cases)("triangulates warped polyhedron faces: $name", async row => {
  const geometry = await buildGeometry((await evaluateScad(row.source)).scene);
  if (geometry?.dimension !== 3) throw new Error("Expected a solid");
  expect(Math.abs(meshVolume(geometry) - row.volume) / row.volume).toBeLessThan(1e-5);
  const edges = new Map<string, number>();
  for (const face of geometry.faces) for (let i = 0; i < face.vertices.length; i++) {
    const a = face.vertices[i]!, b = face.vertices[(i + 1) % face.vertices.length]!;
    const key = a < b ? `${a},${b}` : `${b},${a}`;
    edges.set(key, (edges.get(key) ?? 0) + (a < b ? 1 : -1));
  }
  expect([...edges.values()].every(balance => balance === 0)).toBe(true);
});
