import { expect, test } from "vitest";
import { buildGeometry, evaluateScad, meshVolume } from "./index.js";

const source = `
linear_extrude(100) translate([18.706148721743876,16.2]) difference() {
  circle(d=37.41229744348775,$fn=6);
  circle(d=34.64101615137755,$fn=6);
}
translate([4.676537180435969,8.1,5]) rotate([0,-90,30])
  linear_extrude(.5) translate([0,-7.48245948869755])
    text("a",size=6.734213539827795);
`;

test.each([
  { transform: "", determinant: 1 },
  { transform: "translate([100,-200,300])", determinant: 1 },
  { transform: "rotate([17,23,31])", determinant: 1 },
  { transform: "mirror([1,0,0])", determinant: 1 },
  { transform: "scale([.5,2,3])", determinant: 3 },
  { transform: "multmatrix([[1,.25,0,0],[0,1,.5,0],[0,0,1,0],[0,0,0,1]])", determinant: 1 },
  { transform: 'color("red")', determinant: 1 },
  { transform: "", determinant: 1, colorLabel: true },
])("joins a rotated label to its coplanar wall: $transform", async ({ transform, determinant, colorLabel = false }) => {
  const model = colorLabel ? source.replace("translate([4.676", 'color("red")translate([4.676') : source;
  const mesh = await buildGeometry((await evaluateScad(`${transform}{${model}}`)).scene);
  if (mesh?.dimension !== 3) throw new Error("Expected a solid");
  // OpenSCAD 2026.11-RC1 Manifold, recorded from the same SCAD source.
  expect(Math.abs(meshVolume(mesh) / (12975.021853259337 * determinant) - 1)).toBeLessThan(1e-5);
  const balances = new Map<string, number>();
  for (const face of mesh.faces) for (let i = 0; i < face.vertices.length; i++) {
    const a = face.vertices[i]!, b = face.vertices[(i + 1) % face.vertices.length]!;
    const key = `${Math.min(a, b)},${Math.max(a, b)}`;
    balances.set(key, (balances.get(key) ?? 0) + (a < b ? 1 : -1));
  }
  expect([...balances.values()].filter(balance => balance !== 0)).toEqual([]);
});
