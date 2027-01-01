import { expect, test } from "vitest";
import { buildGeometry, evaluateScad, meshVolume } from "./index.js";

test.each([
  { first: 1, last: 2, volume: 907.6074419452561 },
  { first: 48, last: 49, volume: 410.41999350477795 },
  { first: 54, last: 55, volume: 327.3983306396032 },
  { first: 0, last: 63, volume: 20814.203053476824 }
])("keeps overlapping sloping hulls closed ($first to $last)", async ({ first, last, volume }) => {
  const mesh = await buildGeometry((await evaluateScad(`
    module profile(h) {
      w=2+30*tan(24);
      polygon([[0,0],[0,h+1],[1,h+2],[w-h*tan(24),h+2],[w,2],[w,0]]);
    }
    for(i=[${first}:${last}]) translate([0,0,100/64*i]) hull() {
      linear_extrude(.0001) profile(17+13*cos(i*180/64));
      translate([0,0,100/64]) linear_extrude(.0001) profile(17+13*cos((i+1)*180/64));
    }
  `)).scene);
  if (mesh?.dimension !== 3) throw new Error("Expected a solid");
  // OpenSCAD 2026.11-RC1 Manifold, six-significant-digit OFF coordinates.
  expect(Math.abs(meshVolume(mesh) / volume - 1)).toBeLessThan(1e-5);
  const balances = new Map<string, number>();
  for (const face of mesh.faces) for (let i = 0; i < face.vertices.length; i++) {
    const a = face.vertices[i]!, b = face.vertices[(i + 1) % face.vertices.length]!;
    const key = `${Math.min(a,b)},${Math.max(a,b)}`;
    balances.set(key, (balances.get(key) ?? 0) + (a < b ? 1 : -1));
  }
  expect([...balances.values()].filter(value => value !== 0)).toEqual([]);
});
