import { expect, test } from "vitest";
import { buildGeometry, evaluateScad, meshVolume } from "./index.js";
import { GeometryBudget } from "./geometry-budget.js";
import { cross, subtract } from "./mesh.js";
import { triangulateFace } from "./topology.js";
import native from "./planar-seams.native.json" with { type: "json" };

test.each(native.cases.flatMap(row => ["", "rotate([17,31,43])", "translate([10,-20,30])", "mirror([1,0,0])"].map(transform => ({ ...row, transform }))))(
  "joins rounded profile boundaries without internal faces: $name $transform", async row => {
  const mesh = await buildGeometry((await evaluateScad(`${row.transform}{${row.source}}`)).scene);
  if (mesh?.dimension !== 3) throw new Error("Expected an extruded solid");
  expect(Math.abs(meshVolume(mesh) / row.volume - 1)).toBeLessThan(1e-5);
  const budget = new GeometryBudget({});
  let area = 0;
  const edges = new Map<string, number>();
  for (const face of mesh.faces) {
    const iterator = triangulateFace(mesh, face, budget);
    let step = iterator.next();
    while (!step.done) step = iterator.next();
    for (const triangle of step.value) {
      const [a, b, c] = triangle.vertices.map(index => mesh.vertices[index]!);
      area += Math.hypot(...cross(subtract(b!, a!), subtract(c!, a!))) / 2;
    }
    for (let i = 0; i < face.vertices.length; i++) {
      const a = face.vertices[i]!, b = face.vertices[(i + 1) % face.vertices.length]!;
      const key = `${Math.min(a, b)},${Math.max(a, b)}`;
      edges.set(key, (edges.get(key) ?? 0) + (a < b ? 1 : -1));
    }
  }
  expect(Math.abs(area / row.area - 1)).toBeLessThan(1e-5);
  expect([...edges.values()].filter(balance => balance !== 0)).toEqual([]);
});

test.each(["", "rotate([17,31,43])"])("preserves depth cuts below the planar grid %s", async transform => {
  const source = `${transform}difference(){linear_extrude(1)square(1);translate([0,0,1e-9])linear_extrude(1)square(1);}`;
  const mesh = await buildGeometry((await evaluateScad(source)).scene);
  if (mesh?.dimension !== 3) throw new Error("Expected a thin solid");
  expect(meshVolume(mesh) / 1e-9).toBeCloseTo(1, 5);
});
