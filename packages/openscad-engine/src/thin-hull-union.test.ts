import { expect, test } from "vitest";
import { buildGeometry, evaluateScad, meshVolume } from "./index.js";

// Native OpenSCAD 2026.11-RC1 Manifold: a closed union, volume 73.6311433440
// in its six-decimal OFF output. The two wedges share a very thin end face.
test.each(["", "translate([100,300,500])", "rotate([33,17,9])", "mirror([1,0,0])"])("closes adjoining thin hulls after %s", async transform => {
  const source = `
    module wedge() {
      difference() {
        translate([-sqrt(3)/3*5+sqrt(3)/2*5/8,0,0])
          rotate([90,0,0]) cylinder(r=sqrt(3)/3*5,h=0.00001,$fn=3,center=true);
        translate([0,-2.5,-2.5]) cube(5);
      }
    }
    for(i=[1,2]) ${transform} hull()
      for(j=[i*10,(i+1)*10]) rotate([0,0,j]) translate([22.25,0,j/360*5]) wedge();
  `;
  const mesh = await buildGeometry((await evaluateScad(source)).scene);
  if (mesh?.dimension !== 3) throw new Error("Expected a solid union");
  expect(Math.abs(meshVolume(mesh) / 73.63114334400252 - 1)).toBeLessThan(1e-5);
  const balances = new Map<string, number>();
  for (const face of mesh.faces) for (let i = 0; i < face.vertices.length; i++) {
    const a = face.vertices[i]!, b = face.vertices[(i + 1) % face.vertices.length]!;
    const key = `${Math.min(a,b)},${Math.max(a,b)}`;
    balances.set(key, (balances.get(key) ?? 0) + (a < b ? 1 : -1));
  }
  expect([...balances.values()].filter(value => value !== 0)).toEqual([]);
});
