import { expect, test } from "vitest";
import { buildGeometry, evaluateScad, meshVolume } from "./index.js";

test("expands separated concave profiles without partitioning the gaps between them", async () => {
  const mesh = await buildGeometry((await evaluateScad(`
    minkowski() {
      cube(.1);
      for(i=[0:15]) translate([i*4,0,0]) linear_extrude(1)
        polygon([[0,0],[2,0],[2,1],[1,1],[1,2],[0,2]]);
    }
  `)).scene, { maxOperations: 100_000 });
  if (mesh?.dimension !== 3) throw new Error("Expected expanded solids");
  // Each expanded L has area 3.41 and height 1.1; all 16 remain separate.
  expect(meshVolume(mesh)).toBeCloseTo(16 * 3.41 * 1.1, 8);
  const balances = new Map<string, number>();
  for (const face of mesh.faces) for (let i = 0; i < face.vertices.length; i++) {
    const a = face.vertices[i]!, b = face.vertices[(i + 1) % face.vertices.length]!;
    const key = `${Math.min(a,b)},${Math.max(a,b)}`;
    balances.set(key, (balances.get(key) ?? 0) + (a < b ? 1 : -1));
  }
  expect([...balances.values()].filter(value => value !== 0)).toEqual([]);
});
