import { expect, test } from "vitest";
import { buildGeometry, evaluateScad, meshVolume } from "./index.js";
import { projectMesh } from "./projection.js";
import { cube } from "./primitives.js";
import { GeometryBudget } from "./geometry-budget.js";
import { regionArea } from "./regions.js";

function finish<T>(generator: Generator<void, T>): T {
  for (;;) { const step = generator.next(); if (step.done) return step.value; }
}

test.each([0, 1])("cuts a cube at level %s through subdivided boundary edges", z => {
  const budget = new GeometryBudget({}), mesh = cube([2, 2, 1], false, budget);
  mesh.vertices.push([1, 0, 0], [1, 0, 1]);
  mesh.faces[0]!.vertices = [0, 2, 3, 1, 8];
  mesh.faces[1]!.vertices = [4, 9, 5, 7, 6];
  mesh.faces[2]!.vertices = [0, 8, 1, 5, 9, 4];
  for (const point of mesh.vertices) point[2] -= z;
  const region = finish(projectMesh(mesh, true, budget));
  expect(region.contours).toHaveLength(1);
  expect(region.contours.reduce((sum, c) => sum + regionArea(c), 0)).toBeCloseTo(4, 10);
});

test("cuts separate spans through a concave face", () => {
  const profile = [[0,-1],[3,-1],[3,2],[2,2],[2,0],[1,0],[1,2],[0,2]];
  const vertices: [number, number, number][] = [-1, 1].flatMap(y => profile.map(([x, z]) => [x!, y, z! - 1] as [number, number, number]));
  const faces = [{ vertices: [0,1,2,3,4,5,6,7] }, { vertices: [15,14,13,12,11,10,9,8] }];
  for (let i = 0; i < 8; i++) { const j = (i + 1) % 8; faces.push({ vertices: [j,i,i+8,j+8] }); }
  const region = finish(projectMesh({ dimension: 3, vertices, faces }, true, new GeometryBudget({})));
  expect(region.contours).toHaveLength(2);
  expect(region.contours.reduce((sum, c) => sum + regionArea(c), 0)).toBeCloseTo(4, 10);
});

// Native CGAL retains coplanar end faces. Native Manifold excludes the
// negative-side end face in the first case; the engine keeps closed sections.
test.each([[1,1,1,7], [1,1,2,7], [1,0,2,6]])("cuts touching solids at [%s,%s] with height %s", async (x, y, height, area) => {
  const source = `projection(cut=true)union(){cube([2,2,1]);translate([${x},${y},-1])cube([2,2,${height}]);}`;
  const region = await buildGeometry((await evaluateScad(source)).scene);
  if (region?.dimension !== 2) throw new Error("Expected a section");
  expect(region.contours).toHaveLength(1);
  expect(region.contours.reduce((sum, c) => sum + regionArea(c), 0)).toBeCloseTo(area!, 10);
});

test("discards edge-on numerical slivers when projecting intersected text solids", async () => {
  const source = 'linear_extrude(1)projection()rotate([90,0,0])intersection(){linear_extrude(1000,center=true)text("MIA",font="Liberation Sans");rotate([0,90,0])linear_extrude(1000,center=true)text("MIA",font="Liberation Sans");}';
  const geometry = await buildGeometry((await evaluateScad(source)).scene);
  if (geometry?.dimension !== 3) throw new Error("Expected the extruded footprint");
  // Recorded OpenSCAD 2026.11-RC1 binary STL; allow native glyph and export quantization.
  expect(Math.abs(meshVolume(geometry) / 296.1018139822485 - 1)).toBeLessThan(1e-6);
});


test("joins section endpoints across spatial bucket boundaries", async () => {
  const source = `projection(cut=true)translate([0,0,-0.984375])hull(){
    translate([-60,-25,0])cube([120,25,0.0001]);
    translate([-60,-0.01,1])cube([120,0.01,0.0001]);
  }`;
  const region = await buildGeometry((await evaluateScad(source)).scene);
  if (region?.dimension !== 2) throw new Error("Expected a section");
  expect(region.contours).toHaveLength(1);
  const height = Math.round(0.40296775 * 2 ** 27) / 2 ** 27;
  expect(region.contours.reduce((sum, contour) => sum + regionArea(contour), 0)).toBeCloseTo(120 * height, 8);
});
