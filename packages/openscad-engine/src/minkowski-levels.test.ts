import { expect, test } from "vitest";
import { buildGeometry, evaluateScad, meshVolume } from "./index.js";

// Volumes recorded from OpenSCAD 2027.01.01 OFF exports.
test.each([
  ["rounded cylinder", "minkowski(){cylinder(h=4,r=13,$fn=64);sphere(r=1,$fn=64);}", 3649.572447514752],
  ["rotated cylinder", "minkowski(){rotate([31,17,0])cylinder(h=4,r=3,$fn=16);sphere(r=1,$fn=16);}", 283.8924105946884],
  ["opposing cones", "minkowski(){cylinder(h=4,r1=3,r2=0,$fn=24);cylinder(h=2,r1=0,r2=1,$fn=24);}", 163.57363650479303],
  ["rotated cube layers", "minkowski(){rotate([0,35,0])cube([2,3,4]);cylinder(h=2,r=1,$fn=24);}", 137.8197650496623]
] as const)("bounds convex 3D Minkowski work for %s", async (_name, source, volume) => {
  const mesh = await buildGeometry((await evaluateScad(source)).scene, { maxOperations: 1_000_000, maxVertices: 100_000 });
  if (mesh?.dimension !== 3) throw new Error("Expected a solid");
  expect(meshVolume(mesh)).toBeCloseTo(volume, 6);
  const edges = new Map<string, number>();
  for (const face of mesh.faces) for (let i = 0; i < face.vertices.length; i++) {
    const a = face.vertices[i]!, b = face.vertices[(i + 1) % face.vertices.length]!;
    const key = `${Math.min(a, b)},${Math.max(a, b)}`;
    edges.set(key, (edges.get(key) ?? 0) + (a < b ? 1 : -1));
  }
  expect([...edges.values()].every(count => count === 0)).toBe(true);
});
