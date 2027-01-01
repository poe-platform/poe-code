import { expect, test } from "vitest";
import { buildGeometry, evaluateScad, meshVolume } from "./index.js";

test("keeps a socket closed when overlapping cutters subdivide previous intersections", async () => {
  const mesh = await buildGeometry((await evaluateScad(`
    r = (13/16*25.4)*1.16/2;
    module profile(n, radius) {
      polygon([for(i=[0:n-1]) [radius*cos(i*360/n), radius*sin(i*360/n)]]);
    }
    difference() {
      union() {
        translate([0,0,12.7]) linear_extrude(.6*25.4) profile(30,r+1);
        linear_extrude(12.7) profile(30,r+1);
        translate([0,0,10.7]) cylinder(r=r+1,h=2,$fn=30);
      }
      translate([0,0,12.6]) linear_extrude(.6*25.4+1) profile(6,r);
      translate([0,0,12.6]) rotate(30) linear_extrude(.6*25.4+1) profile(6,r);
    }
  `)).scene);
  if (mesh?.dimension !== 3) throw new Error("Expected a solid socket");
  // OpenSCAD 2026.11-RC1 Manifold, recorded from its six-decimal OFF export.
  expect(Math.abs(meshVolume(mesh) / 8537.379364977678 - 1)).toBeLessThan(1e-6);
  const balances = new Map<string, number>();
  for (const face of mesh.faces) for (let i = 0; i < face.vertices.length; i++) {
    const a = face.vertices[i]!, b = face.vertices[(i + 1) % face.vertices.length]!;
    const key = `${Math.min(a,b)},${Math.max(a,b)}`;
    balances.set(key, (balances.get(key) ?? 0) + (a < b ? 1 : -1));
  }
  expect([...balances.values()].filter(value => value !== 0)).toEqual([]);
});
