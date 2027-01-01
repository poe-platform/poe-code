import { expect, test } from "vitest";
import { buildGeometry, evaluateScad, meshVolume } from "./index.js";

test.each([360, -360])("revolves a fine profile through %s degrees without allocating interior rings", async angle => {
  const scene = (await evaluateScad(`rotate_extrude(angle=${angle},$fn=64)translate([5,0])circle(1,$fn=64);`)).scene;
  const mesh = await buildGeometry(scene, { maxVertices: 12_000 });
  if (mesh?.dimension !== 3) throw new Error("Expected a solid");
  // The polygonal cross section and circular path each contribute sin(2π/n).
  expect(meshVolume(mesh)).toBeCloseTo(64 * 64 / 2 * 5 * Math.sin(Math.PI / 32) ** 2, 9);
  expect(new Set(mesh.faces.flatMap(face => face.vertices)).size).toBe(mesh.vertices.length);
  const edges = new Map<string, number>();
  for (const face of mesh.faces) for (let i = 0; i < face.vertices.length; i++) {
    const a = face.vertices[i]!, b = face.vertices[(i + 1) % face.vertices.length]!;
    const key = `${Math.min(a, b)},${Math.max(a, b)}`;
    edges.set(key, (edges.get(key) ?? 0) + (a < b ? 1 : -1));
  }
  expect([...edges.values()].filter(value => value !== 0)).toEqual([]);
  await expect(buildGeometry(scene, { maxVertices: 100 })).rejects.toThrow("vertex limit");
});

test.each([1, -1])("preserves profile holes on side %s of the revolution axis", async side => {
  const scene = (await evaluateScad(`rotate_extrude($fn=24)scale([${side},1])translate([3,0])
    difference(){square(2);translate([.5,.5])square(1);}`)).scene;
  const mesh = await buildGeometry(scene, { maxVertices: 1_200 });
  if (mesh?.dimension !== 3) throw new Error("Expected a solid");
  expect(meshVolume(mesh)).toBeCloseTo(3 * 4 * 24 * Math.sin(Math.PI / 12), 9);
  expect(new Set(mesh.faces.flatMap(face => face.vertices)).size).toBe(mesh.vertices.length);
});
