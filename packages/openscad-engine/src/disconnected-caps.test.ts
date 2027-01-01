import { expect, test } from "vitest";
import { buildGeometry, evaluateScad, meshVolume } from "./index.js";

test.each([false, true])("bounds cap subdivision for separated profiles (holes=%s)", async holes => {
  const profiles = `for(i=[0:15])translate([1+3*i,1])polygon([[0,0],[1,1+i/16],[0,3+i/16]]);`;
  const scene = (await evaluateScad(`linear_extrude(2)${holes ? `difference(){square([50,5]);${profiles}}` : profiles}`)).scene;
  const mesh = await buildGeometry(scene, { maxFaces: 1_000 });
  if (mesh?.dimension !== 3) throw new Error("Expected a solid");
  expect(meshVolume(mesh)).toBeCloseTo(holes ? 444.5 : 55.5, 10);
  const edges = new Map<string, number>();
  for (const face of mesh.faces) for (let i = 0; i < face.vertices.length; i++) {
    const a = face.vertices[i]!, b = face.vertices[(i + 1) % face.vertices.length]!;
    const key = `${Math.min(a, b)},${Math.max(a, b)}`;
    edges.set(key, (edges.get(key) ?? 0) + (a < b ? 1 : -1));
  }
  expect([...edges.values()].filter(value => value !== 0)).toEqual([]);
});
