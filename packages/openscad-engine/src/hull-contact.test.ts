import { expect, test } from "vitest";
import { buildGeometry, evaluateScad, meshVolume } from "./index.js";

// Both OpenSCAD 2026.11-RC1 backends produce a closed union with volume
// 29566.4. The polygon's input-grid rounding places its upper edge just above
// the box; constructing the box through hull() must not erase that boundary.
test.each(["direct", "hull", "cut"])("joins a rounded extrusion to a %s box", async construction => {
  const box = "translate([-80,0,0]) cube([80,80,4.6]);";
  const solid = construction === "cut" ? `difference() {
    ${box}
    translate([0,3.2,4.8]) scale([sqrt(12),2,2]) translate([0,0,-4.8]) hull() {
      rotate([0,0,90]) cylinder(h=4.8,r1=2,r2=0,$fn=3);
      translate([0,-3,0]) rotate([-90,0,0]) linear_extrude(.1)
        polygon([[0,-4.8],[-sqrt(3),0],[sqrt(3),0]]);
    }
  }` : `${construction === "hull" ? "hull()" : ""} ${box}`;
  const mesh = await buildGeometry((await evaluateScad(`
    ${solid}
    translate([0,16,0]) rotate([-90,0,0]) linear_extrude(16)
      polygon([[2,0],[3,-1],[0,-4.6],[-4.6,-4.6],[-4.6,0]]);
  `)).scene);
  if (mesh?.dimension !== 3) throw new Error("Expected a solid");
  const balances = new Map<string, number>();
  for (const face of mesh.faces) for (let i = 0; i < face.vertices.length; i++) {
    const a = face.vertices[i]!, b = face.vertices[(i + 1) % face.vertices.length]!;
    const key = `${Math.min(a, b)},${Math.max(a, b)}`;
    balances.set(key, (balances.get(key) ?? 0) + (a < b ? 1 : -1));
  }
  expect([...balances.values()].filter(value => value !== 0)).toEqual([]);
  // Both native backends give 29541.000181916672 for the cut box in OFF's
  // rounded coordinates. Its distant cutter must not erase the adjoining face.
  expect(meshVolume(mesh)).toBeCloseTo(construction === "cut" ? 29541.000181916672 : 29566.4, 4);
});
