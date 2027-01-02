import { expect, test } from "vitest";
import { buildGeometry, evaluateScad } from "./index.js";
import { GeometryBudget } from "./geometry-budget.js";
import { meshVolume, type Mesh, type Region } from "./mesh.js";
import { regionArea } from "./regions.js";
import { triangulateRegion } from "./triangulate.js";

const pair = `union() {
  polygon([[9.062095837349379,14.832119738569117],[28.923333,5.499992],[15.61817,27.426222]]);
  polygon([[5.725978,8.423497],[26.812378199662447,48.93009490571278],[0.8474184175197834,10.963114372792688]]);
}`;

function incidents(mesh: Mesh): Map<string, number[]> {
  const edges = new Map<string, number[]>();
  for (const face of mesh.faces) for (let i = 0; i < face.vertices.length; i++) {
    const a = face.vertices[i]!, b = face.vertices[(i + 1) % face.vertices.length]!;
    const key = `${Math.min(a, b)},${Math.max(a, b)}`;
    const directions = edges.get(key) ?? [];
    directions.push(a < b ? 1 : -1); edges.set(key, directions);
  }
  return edges;
}

test.each([
  { name: "near square", source: `union(){${pair}translate([120,100])square(1);}`, volume: 282.2409033459031 },
  { name: "distant X square", source: `union(){${pair}translate([240,100])square(1);}`, volume: 282.2409033459031 },
  { name: "distant Y square", source: `union(){${pair}translate([100,240])square(1);}`, volume: 282.2409033459031 },
  { name: "whole translation", source: `translate([1920,0])${pair}`, volume: 281.2409033459031 }
])("keeps every extrusion edge paired for $name", async ({ source, volume }) => {
  const evaluation = await evaluateScad(`linear_extrude(1)${source}`);
  expect(evaluation.diagnostics).toEqual([]);
  const solid = await buildGeometry(evaluation.scene);
  if (solid?.dimension !== 3) throw new Error("Expected a solid");
  // Expected area uses the unrounded coordinates; polygon input rounds to
  // a 2^-27 grid before the union, changing the area by less than 1e-7.
  expect(meshVolume(solid)).toBeCloseTo(volume, 6);
  for (const directions of incidents(solid).values()) expect(directions.sort()).toEqual([-1, 1]);
});

test.each([
  { x: 120, y: 100, shift: 0 }, { x: 240, y: 100, shift: 0 },
  { x: 100, y: 240, shift: 0 }, { x: 120, y: 100, shift: 1920 }
])("keeps cap cuts manifold at $x,$y with translation $shift", ({ x, y, shift }) => {
  // Recorded normalized contour: its shallow notch produces nearby cuts on
  // opposite sides of a rounding-cell boundary when the bounds grow.
  const region: Region = { dimension: 2, contours: [
    [[5.725978,8.423497],[9.065122905142655,14.837934682145868],
      [9.062095837349379,14.832119738569117],[28.923333,5.499992],
      [15.618170272191538,27.426221551442225],[26.812378199662447,48.93009490571278],
      [0.8474184175197834,10.963114372792688]],
    [[x,y],[x+1,y],[x+1,y+1],[x,y+1]]
  ] };
  for (const contour of region.contours) for (const point of contour) point[0] += shift;
  const original = structuredClone(region);
  const execution = triangulateRegion(region, new GeometryBudget({}));
  let cap: Mesh;
  for (;;) { const step = execution.next(); if (step.done) { cap = step.value; break; } }
  for (const [key, directions] of incidents(cap)) {
    if (directions.length === 1) {
      const [a, b] = key.split(",").map(index => cap.vertices[Number(index)]!);
      const x = (a![0] + b![0]) / 2, y = (a![1] + b![1]) / 2;
      expect(region.contours.some(contour => contour.some((p, i) => {
        const q = contour[(i + 1) % contour.length]!;
        const dx = q[0] - p[0], dy = q[1] - p[1];
        const t = Math.max(0, Math.min(1, ((x - p[0]) * dx + (y - p[1]) * dy) / (dx * dx + dy * dy)));
        return Math.hypot(x - p[0] - t * dx, y - p[1] - t * dy) < 1e-8;
      }))).toBe(true);
    } else expect(directions.sort()).toEqual([-1, 1]);
  }
  const area = cap.faces.reduce((sum, face) => sum + regionArea(face.vertices.map(i => [cap.vertices[i]![0], cap.vertices[i]![1]])), 0);
  expect(area).toBeCloseTo(region.contours.reduce((sum, contour) => sum + regionArea(contour), 0), 7);
  expect(region).toEqual(original);
});

test.each(["[0.000001,1]", "[1,0.000001]"])("preserves a narrow %s profile beside a distant component", async size => {
  const evaluation = await evaluateScad(`linear_extrude(1)union(){square(${size});translate([1920,100])square(1);}`);
  const solid = await buildGeometry(evaluation.scene);
  if (solid?.dimension !== 3) throw new Error("Expected a solid");
  // The narrow side rounds to 134 units of the native 2^-27 planar grid.
  expect(meshVolume(solid)).toBeCloseTo(1 + 134 / 134217728, 10);
  for (const directions of incidents(solid).values()) expect(directions.sort()).toEqual([-1, 1]);
});
