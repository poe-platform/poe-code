import { expect, test } from "vitest";
import { hull3 } from "./hull.js";
import { GeometryBudget } from "./geometry-budget.js";
import type { Mesh, Vec3 } from "./mesh.js";
import { evaluateScad, buildGeometry, meshVolume, meshBounds } from "./index.js";
import native from "./hull.native.json" with { type: "json" };

test("preserves winding along the nearly coplanar horizon of tapered profiles", async () => {
  const result = await buildGeometry((await evaluateScad(`$fn=64;hull(){
    linear_extrude(.0001)polygon([[0,0],[0,20.536174186209667],[1,21.536174186209667],
      [6.6587954103713916,21.536174186209667],[15.356860559256083,2],[15.356860559256083,0]]);
    translate([0,0,1.5625])linear_extrude(.0001)polygon([[0,0],[0,19.907496167919703],
      [1,20.907496167919703],[6.938700897937009,20.907496167919703],[15.356860559256083,2],[15.356860559256083,0]]);
  }`)).scene);
  if (result?.dimension !== 3) throw new Error("Expected a convex hull");
  const edges = new Map<string, number[]>();
  for (const face of result.faces) for (let i = 0; i < face.vertices.length; i++) {
    const a = face.vertices[i]!, b = face.vertices[(i + 1) % face.vertices.length]!, key = a < b ? `${a},${b}` : `${b},${a}`;
    const directions = edges.get(key) ?? []; directions.push(a < b ? 1 : -1); edges.set(key, directions);
  }
  for (const directions of edges.values()) expect(directions.sort()).toEqual([-1, 1]);
});

test.each(native)("bounds hull expansion work for $n curved facets", async row => {
  const result = await buildGeometry((await evaluateScad(row.source)).scene, { maxOperations: row.n * row.n * 96 });
  if (result?.dimension !== 3) throw new Error("Expected a convex hull");
  expect(Math.abs(meshVolume(result) - row.volume) / row.volume).toBeLessThan(1e-5);
  const bounds = meshBounds(result);
  for (let axis = 0; axis < 3; axis++) {
    expect(bounds.min[axis]).toBeCloseTo(row.bounds.min[axis]!, 4);
    expect(bounds.max[axis]).toBeCloseTo(row.bounds.max[axis]!, 4);
  }
  const edges = new Map<string, number[]>();
  for (const face of result.faces) for (let i = 0; i < face.vertices.length; i++) {
    const a = face.vertices[i]!, b = face.vertices[(i + 1) % face.vertices.length]!, key = a < b ? `${a},${b}` : `${b},${a}`;
    const directions = edges.get(key) ?? []; directions.push(a < b ? 1 : -1); edges.set(key, directions);
  }
  for (const directions of edges.values()) expect(directions.sort()).toEqual([-1, 1]);
});

test.each([false, true])("keeps a closed hull with duplicate, coplanar and interior points (reversed=%s)", reversed => {
  const points: Vec3[] = [];
  for (let x = -2; x <= 2; x++) for (let y = -2; y <= 2; y++) for (let z = -2; z <= 2; z++) points.push([x, y, z]);
  points.push(...points.map(point => [...point] as Vec3));
  if (reversed) points.reverse();
  const original = structuredClone(points), execution = hull3(points, new GeometryBudget({ maxOperations: 25_000 }));
  let result: Mesh;
  for (;;) { const step = execution.next(); if (step.done) { result = step.value; break; } }
  expect(points).toEqual(original);
  expect(meshVolume(result)).toBeCloseTo(64, 10);
  expect(meshBounds(result)).toEqual({ min: [-2, -2, -2], max: [2, 2, 2] });
  const edges = new Map<string, number[]>();
  for (const face of result.faces) for (let i = 0; i < face.vertices.length; i++) {
    const a = face.vertices[i]!, b = face.vertices[(i + 1) % face.vertices.length]!, key = a < b ? `${a},${b}` : `${b},${a}`;
    const directions = edges.get(key) ?? []; directions.push(a < b ? 1 : -1); edges.set(key, directions);
  }
  for (const directions of edges.values()) expect(directions.sort()).toEqual([-1, 1]);
});
