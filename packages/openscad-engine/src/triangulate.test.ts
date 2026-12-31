import { expect, test } from "vitest";
import { evaluateScad } from "./evaluate.js";
import { buildGeometry } from "./geometry.js";
import { GeometryBudget } from "./geometry-budget.js";
import { meshVolume, type Mesh, type Region } from "./mesh.js";
import { triangulateRegion } from "./triangulate.js";
import native from "./triangulate.native.json" with { type: "json" };

test.each([false, true].flatMap(vertical => [8, 32, 128, 512].map(count => ({ vertical, count }))))(
  "bounds cap scanning for $count separated squares (vertical=$vertical)", ({ count, vertical }) => {
  const region: Region = { dimension: 2, contours: Array.from({ length: count }, (_, i) => {
    const x = vertical ? 0 : 3 * i, y = vertical ? 3 * i : 0;
    const contour: Region["contours"][number] = [[x, y], [x + 1, y], [x + 1, y + 1], [x, y + 1]];
    return i % 2 ? contour.reverse() : contour;
  }) };
  const original = structuredClone(region);
  // Vertical slabs have two local edges and cuts: linear work even with gaps.
  // Horizontal slabs retain logarithmic searches in their shared cut lists.
  const budget = new GeometryBudget({ maxOperations: vertical ? 24 * count : count * (18 + 2 * Math.ceil(Math.log2(2 * count))) + 2 });
  const execution = triangulateRegion(region, budget);
  let result: Mesh;
  for (;;) { const step = execution.next(); if (step.done) { result = step.value; break; } }
  const expected: Mesh = { dimension: 3, vertices: [], faces: [] };
  for (let i = 0; i < count; i++) {
    const x = vertical ? 0 : 3 * i, y = vertical ? 3 * i : 0;
    const start = expected.vertices.length;
    expected.vertices.push([x, y, 0], [x + 1, y, 0], [x + 1, y + 1, 0], [x, y + 1, 0], [x + 0.5, y + 0.5, 0]);
    for (let j = 0; j < 4; j++) expected.faces.push({ vertices: [start + 4, start + j, start + (j + 1) % 4] });
  }
  // Exact vertices and winding also rule out triangles bridging components.
  expect(result).toEqual(expected);
  expect(region).toEqual(original);
});

test("ignores edges collapsed by snapped heights without mutating the profile", () => {
  const contour: Region["contours"][number] = [[0, 0], [2, 0], [2, 1], [2, 2], [0, 2]];
  const region: Region = { dimension: 2, contours: [[...contour.slice(0, 3), [2, 1 + 1e-13], ...contour.slice(3)]] };
  const original = structuredClone(region);
  const results = [region, { dimension: 2 as const, contours: [contour] }].map(profile => {
    const execution = triangulateRegion(profile, new GeometryBudget({}));
    for (;;) { const step = execution.next(); if (step.done) return step.value; }
  });
  expect(results[0]).toEqual(results[1]);
  expect(region).toEqual(original);
});

test.each([
  ...native.cases.map(row => ({ ...row, area: row.volume })),
  { name: "overlap", source: "union(){square(2);translate([1,0])square(2);}", area: 6 },
  { name: "hole", source: "difference(){square(4);translate([1,1])square(2);}", area: 12 },
  { name: "reversed winding", source: "polygon([[0,0],[0,3],[1,3],[1,1],[3,1],[3,0]]);", area: 5 },
  { name: "touching corners", source: "union(){square(2);translate([2,2])square(2);}", area: 8 },
  { name: "shared slab subdivisions", source: "polygon([[0,0],[3,0],[3,1],[1,1],[1,3],[0,3]]);", area: 5 },
  { name: "near-equal levels", source: "union(){square(2);translate([3,0.0000000000001])square(2);}", area: 8 },
  { name: "edge collapsed by snapping", source: "polygon([[0,0],[2,0],[2,1],[2,1.0000000000001],[2,2],[0,2]]);", area: 4 }
])("preserves cap area and closed extrusion for $name", async row => {
  const { source, area } = row;
  const result = await buildGeometry((await evaluateScad(`linear_extrude(1) ${source}`)).scene);
  if (result?.dimension !== 3) throw new Error("Expected a solid");
  expect(meshVolume(result)).toBeCloseTo(area, 9);
  if ("bounds" in row) {
    expect([0, 1, 2].map(axis => Math.min(...result.vertices.map(v => v[axis]!)))).toEqual(row.bounds[0]);
    expect([0, 1, 2].map(axis => Math.max(...result.vertices.map(v => v[axis]!)))).toEqual(row.bounds[1]);
    expect(result.vertices).toHaveLength(10 * row.count);
    expect(result.faces).toHaveLength(16 * row.count);
  }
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
  for (const directions of edges.values()) {
    expect(directions.reduce((sum, direction) => sum + direction, 0)).toBe(0);
    if ("bounds" in row) expect(directions).toHaveLength(2);
  }
});
