import { expect, test } from "vitest";
import { buildGeometry, evaluateScad, meshVolume } from "./index.js";

test("bounds the union work for a detailed concave Minkowski sum", async () => {
  const source = "minkowski(){linear_extrude(2)polygon([for(i=[0:71])let(r=i%2?5:10)[r*cos(i*5),r*sin(i*5)]]);cube(1,center=true);}";
  const mesh = await buildGeometry((await evaluateScad(source)).scene, { maxOperations: 600_000 });
  if (mesh?.dimension !== 3) throw new Error("Expected a solid");
  // Recorded native OpenSCAD binary STL volume.
  expect(meshVolume(mesh)).toBeCloseTo(964.2457011211919, 4);
  const edges = new Map<string, number>();
  for (const face of mesh.faces) for (let i = 0; i < face.vertices.length; i++) {
    const a = face.vertices[i]!, b = face.vertices[(i + 1) % face.vertices.length]!;
    const key = `${Math.min(a,b)},${Math.max(a,b)}`;
    edges.set(key, (edges.get(key) ?? 0) + (a < b ? 1 : -1));
  }
  expect([...edges.values()].every(balance => balance === 0)).toBe(true);
});
