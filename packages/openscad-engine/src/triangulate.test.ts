import { expect, test } from "vitest";
import { evaluateScad } from "./evaluate.js";
import { buildGeometry } from "./geometry.js";
import { GeometryBudget } from "./geometry-budget.js";
import { meshVolume, type Mesh, type Region } from "./mesh.js";
import { triangulateRegion } from "./triangulate.js";

test.each([8, 32, 128])("bounds cut scanning for %s separated squares", count => {
  const region: Region = { dimension: 2, contours: Array.from({ length: count }, (_, i) => [
    [3 * i, 0], [3 * i + 1, 0], [3 * i + 1, 1], [3 * i, 1]
  ]) };
  const original = structuredClone(region);
  // Two binary searches per slab plus input edges and the four local cuts.
  const budget = new GeometryBudget({ maxOperations: count * (12 + 2 * Math.ceil(Math.log2(2 * count))) + 2 });
  const execution = triangulateRegion(region, budget);
  let result: Mesh;
  for (;;) { const step = execution.next(); if (step.done) { result = step.value; break; } }
  const expected: Mesh = { dimension: 3, vertices: [], faces: [] };
  for (let i = 0; i < count; i++) {
    const start = expected.vertices.length;
    expected.vertices.push([3 * i, 0, 0], [3 * i + 1, 0, 0], [3 * i + 1, 1, 0], [3 * i, 1, 0], [3 * i + 0.5, 0.5, 0]);
    for (let j = 0; j < 4; j++) expected.faces.push({ vertices: [start + 4, start + j, start + (j + 1) % 4] });
  }
  // Exact vertices and winding also rule out triangles bridging components.
  expect(result).toEqual(expected);
  expect(region).toEqual(original);
});

test.each([
  ...[8, 32, 128].map(count => ({ name: `${count} separated squares`, source: `for(i=[0:${count - 1}])translate([3*i,0])square(1);`, area: count })),
  { name: "overlap", source: "union(){square(2);translate([1,0])square(2);}", area: 6 },
  { name: "hole", source: "difference(){square(4);translate([1,1])square(2);}", area: 12 },
  { name: "touching corners", source: "union(){square(2);translate([2,2])square(2);}", area: 8 },
  { name: "shared slab subdivisions", source: "polygon([[0,0],[3,0],[3,1],[1,1],[1,3],[0,3]]);", area: 5 },
  { name: "near-equal levels", source: "union(){square(2);translate([3,0.0000000000001])square(2);}", area: 8 }
])("preserves cap area and closed extrusion for $name", async ({ source, area }) => {
  const result = await buildGeometry((await evaluateScad(`linear_extrude(1) ${source}`)).scene);
  if (result?.dimension !== 3) throw new Error("Expected a solid");
  expect(meshVolume(result)).toBeCloseTo(area, 9);
  let capArea = 0;
  const edges = new Map<string, number[]>();
  for (const face of result.faces) {
    for (let i = 0; i < face.vertices.length; i++) {
      const a = face.vertices[i]!, b = face.vertices[(i + 1) % face.vertices.length]!;
      const key = `${Math.min(a, b)},${Math.max(a, b)}`;
      const directions = edges.get(key) ?? [];
      directions.push(a < b ? 1 : -1); edges.set(key, directions);
    }
    const [a, b, c] = face.vertices.map(i => result.vertices[i]!);
    if (a![2] === 1 && b![2] === 1 && c![2] === 1)
      capArea += ((b![0] - a![0]) * (c![1] - a![1]) - (b![1] - a![1]) * (c![0] - a![0])) / 2;
  }
  expect(capArea).toBeCloseTo(area, 9);
  // Touching solids can share an edge, but every directed edge must pair.
  for (const directions of edges.values()) expect(directions.reduce((sum, direction) => sum + direction, 0)).toBe(0);
});
