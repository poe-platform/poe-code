import { expect, test } from "vitest";
import { buildGeometry, evaluateScad, meshVolume } from "./index.js";

test.each([
  { precision: 10_000, volume: 106.68188854306064 },
  { precision: 1_000_000, volume: 106.68061555988112 }
])("preserves rounded solids across shallow cuts at coordinate precision $precision", async ({ precision, volume }) => {
  const mesh = await buildGeometry((await evaluateScad(`
    intersection_for(i=[0:3]) rotate([0,0,i*72]) difference() {
      minkowski() {
        linear_extrude(4,center=true)
          polygon([for(j=[0:4]) [for(a=[cos(j*72),sin(j*72)]) round(3*a*${precision})/${precision}]]);
        sphere(.2,$fn=15);
      }
      rotate([0,45,0]) translate([1,0,1]) cube([2,.3,1],center=true);
    }
  `)).scene);
  if (mesh?.dimension !== 3) throw new Error("Expected a solid");
  // OpenSCAD 2026.11-RC1 Manifold, six-decimal OFF exports.
  expect(Math.abs(meshVolume(mesh) / volume - 1)).toBeLessThan(2e-6);
  const balances = new Map<string, number>();
  for (const face of mesh.faces) for (let i = 0; i < face.vertices.length; i++) {
    const a = face.vertices[i]!, b = face.vertices[(i + 1) % face.vertices.length]!;
    const key = `${Math.min(a,b)},${Math.max(a,b)}`;
    balances.set(key, (balances.get(key) ?? 0) + (a < b ? 1 : -1));
  }
  expect([...balances.values()].filter(value => value !== 0)).toEqual([]);
});
