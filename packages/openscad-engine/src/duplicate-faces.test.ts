import { expect, test } from "vitest";
import { buildGeometry, evaluateScad, meshVolume } from "./index.js";
import { cross, subtract } from "./mesh.js";
import native from "./duplicate-faces.native.json" with { type: "json" };

test.each(native.cases)("matches native repeated faces: $source", async ({ source, volume, area }) => {
  const mesh = await buildGeometry((await evaluateScad(source)).scene);
  if (mesh?.dimension !== 3) throw new Error("Expected a solid");
  expect(meshVolume(mesh)).toBeCloseTo(volume, 8);
  let actualArea = 0;
  const edges = new Map<string, number>();
  for (const face of mesh.faces) {
    const a = mesh.vertices[face.vertices[0]!]!;
    for (let i = 1; i + 1 < face.vertices.length; i++) {
      const b = mesh.vertices[face.vertices[i]!]!, c = mesh.vertices[face.vertices[i + 1]!]!;
      actualArea += Math.hypot(...cross(subtract(b, a), subtract(c, a))) / 2;
    }
    for (let i = 0; i < face.vertices.length; i++) {
      const a = face.vertices[i]!, b = face.vertices[(i + 1) % face.vertices.length]!;
      const key = a < b ? `${a},${b}` : `${b},${a}`;
      edges.set(key, (edges.get(key) ?? 0) + (a < b ? 1 : -1));
    }
  }
  expect(actualArea).toBeCloseTo(area, 8);
  if (source.startsWith("intersection")) expect([...edges.values()].filter(n => n !== 0)).toEqual([]);
});
