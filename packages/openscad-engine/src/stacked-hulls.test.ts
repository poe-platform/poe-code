import { expect, test } from "vitest";
import { buildGeometry, evaluateScad, meshVolume } from "./index.js";

test.each([1, 6])("keeps %i rotated stacks of expanding hulls closed along nearly coplanar sides", async count => {
  const mesh = await buildGeometry((await evaluateScad(`
    module profile(k) {
      a=50*cos(30); b=25; f=1+.7*cos(270+k*30);
      polygon([[0,0],[a*f,-b*f],[(a+b)*f,0],[a*f,b*f]]);
    }
    for(j=[0:${count}-1]) rotate([0,0,j*60]) for(k=[0:1]) hull() {
      translate([0,0,k*10]) linear_extrude(2) profile(k);
      translate([0,0,(k+1)*10]) linear_extrude(1) profile(k+1);
    }
  `)).scene);
  if (mesh?.dimension !== 3) throw new Error("Expected a solid");
  // OpenSCAD 2026.11-RC1 Manifold: one sector, six-decimal OFF export.
  expect(Math.abs(meshVolume(mesh) / (count * 65553.96125333788) - 1)).toBeLessThan(1e-6);
  const balances = new Map<string, number>();
  for (const face of mesh.faces) for (let i = 0; i < face.vertices.length; i++) {
    const a = face.vertices[i]!, b = face.vertices[(i + 1) % face.vertices.length]!;
    const key = `${Math.min(a,b)},${Math.max(a,b)}`;
    balances.set(key, (balances.get(key) ?? 0) + (a < b ? 1 : -1));
  }
  expect([...balances.values()].filter(value => value !== 0)).toEqual([]);
});
