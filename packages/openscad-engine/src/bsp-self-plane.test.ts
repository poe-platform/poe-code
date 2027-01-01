import { expect, test } from "vitest";
import { buildGeometry, evaluateScad, meshVolume } from "./index.js";

test("classifies thin cap triangles against their own planes within the work budget", async () => {
  const source = `$fn=8;
    difference(){
      rotate([0,20,0])linear_extrude(10)rotate(180)union(){
        circle(3.5);
        translate([0,-3.5])polygon([
          [-1.449747468305833,0],[1.449747468305833,0],
          [2.4748737341529163,1.0251262658470834],[-2.4748737341529163,1.0251262658470834]
        ]);
      }
      translate([-55,-3.5,3])cube([220,3.5,200]);
    }`;
  const mesh = await buildGeometry((await evaluateScad(source)).scene, { maxOperations: 50_000 });
  if (mesh?.dimension !== 3) throw new Error("Expected a solid");
  // OpenSCAD 2026.11-RC1 Manifold OFF, rounded to six significant digits.
  expect(meshVolume(mesh)).toBeCloseTo(243.41065951227097, 3);
  const edges = new Map<string, number>();
  for (const face of mesh.faces) for (let i = 0; i < face.vertices.length; i++) {
    const a = face.vertices[i]!, b = face.vertices[(i + 1) % face.vertices.length]!;
    const key = a < b ? `${a},${b}` : `${b},${a}`;
    edges.set(key, (edges.get(key) ?? 0) + (a < b ? 1 : -1));
  }
  expect([...edges.values()].every(count => count === 0)).toBe(true);
});
