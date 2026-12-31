import { expect, test } from "vitest";
import { linearExtrude } from "./extrude.js";
import { evaluateScad } from "./evaluate.js";
import { buildGeometry } from "./geometry.js";
import { GeometryBudget } from "./geometry-budget.js";
import { cross, meshBounds, meshVolume, subtract, type Region } from "./mesh.js";
import { conformMesh } from "./topology.js";

function finish<T>(execution: Generator<void, T>): T {
  for (;;) { const step = execution.next(); if (step.done) return step.value; }
}

test.each([1, 8, 32, 128].flatMap(count => [1, 4].map(slices => ({ count, slices }))))(
  "joins caps and sides before repair for $count L profiles and $slices slices", ({ count, slices }) => {
  const region: Region = { dimension: 2, contours: Array.from({ length: count }, (_, i) =>
    [[0, 20 * i], [3, 20 * i], [3, 20 * i + 1], [1, 20 * i + 1], [1, 20 * i + 3], [0, 20 * i + 3]]) };
  const original = structuredClone(region);
  const result = finish(linearExtrude(region, 1, [0, 0, 1], false, 0, slices, [1, 1], undefined, [0, 12, 2],
    new GeometryBudget({ maxOperations: count * (400 + 100 * slices) })));
  const edges = new Map<string, number[]>();
  let area = 0, edgeCount = 0;
  for (const face of result.faces) {
    edgeCount += face.vertices.length;
    for (let i = 0; i < face.vertices.length; i++) {
      const a = face.vertices[i]!, b = face.vertices[(i + 1) % face.vertices.length]!;
      const key = `${Math.min(a, b)},${Math.max(a, b)}`;
      const directions = edges.get(key) ?? [];
      directions.push(a < b ? 1 : -1); edges.set(key, directions);
    }
    const a = result.vertices[face.vertices[0]!]!;
    for (let i = 1; i + 1 < face.vertices.length; i++) {
      const b = result.vertices[face.vertices[i]!]!, c = result.vertices[face.vertices[i + 1]!]!;
      area += Math.hypot(...cross(subtract(b, a), subtract(c, a))) / 2;
    }
  }
  for (const directions of edges.values()) expect(directions.sort()).toEqual([-1, 1]);
  expect(meshVolume(result)).toBeCloseTo(5 * count, 9);
  expect(area).toBeCloseTo(22 * count, 9);
  expect(meshBounds(result)).toEqual({ min: [0, 0, 0], max: [3, 20 * (count - 1) + 3, 1] });
  expect(region).toEqual(original);
  // Conformance must finish after the edge-balance scan, without welding or
  // searching coordinates. The budget depends only on output edge incidence.
  expect(finish(conformMesh(result, new GeometryBudget({ maxOperations: edgeCount })))).toBe(result);
  if (slices > 1) expect(result.vertices.filter(point => point[2] === 0.5)).toHaveLength(6 * count);
});

test.each([
  "difference(){square(4);translate([1,1])square(2);}",
  "polygon([[0,0],[0,3],[1,3],[1,1],[3,1],[3,0]]);",
  "polygon([[0,0],[1,0],[2,0]]);",
  `text("${"M".repeat(128)}",size=10);`
])("keeps conformance to one edge scan for %s", async source => {
  const region = await buildGeometry((await evaluateScad(source)).scene);
  if (region?.dimension !== 2) throw new Error("Expected a profile");
  const original = structuredClone(region);
  const result = finish(linearExtrude(region, 1, [0, 0, 1], false, 0, 1, [1, 1], undefined, [0, 12, 2], new GeometryBudget({})));
  const edgeCount = result.faces.reduce((count, face) => count + face.vertices.length, 0);
  expect(finish(conformMesh(result, new GeometryBudget({ maxOperations: edgeCount })))).toBe(result);
  expect(region).toEqual(original);
});
