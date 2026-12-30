import { fragments, cosDegrees, sinDegrees } from "./math.js";
import type { GeometryBudget } from "./geometry-budget.js";
import type { Mesh, Vec3, Face } from "./mesh.js";
import { weldMesh } from "./topology.js";

export function cube(size: Vec3, center: boolean, budget: GeometryBudget): Mesh {
  if (size.some(value => value <= 0 || !Number.isFinite(value))) return { dimension: 3, vertices: [], faces: [] };
  budget.allocate(8, 6);
  const vertices: Vec3[] = [];
  for (let z = 0; z < 2; z++) for (let y = 0; y < 2; y++) for (let x = 0; x < 2; x++)
    vertices.push([(x - (center ? 0.5 : 0)) * size[0], (y - (center ? 0.5 : 0)) * size[1], (z - (center ? 0.5 : 0)) * size[2]]);
  return { dimension: 3, convex: true, vertices, faces: [[0, 2, 3, 1], [4, 5, 7, 6], [0, 1, 5, 4], [2, 6, 7, 3], [0, 4, 6, 2], [1, 3, 7, 5]].map(vertices => ({ vertices })) };
}

export function* cylinder(height: number, bottom: number, top: number, center: boolean, quality: [number, number, number], budget: GeometryBudget): Generator<void, Mesh> {
  const mesh: Mesh = { dimension: 3, convex: true, vertices: [], faces: [] };
  if (![height, bottom, top].every(Number.isFinite) || height <= 0 || bottom < 0 || top < 0 || bottom === 0 && top === 0) return mesh;
  const sides = fragments(Math.max(bottom, top), ...quality);
  if (!sides) return mesh;
  budget.allocate(sides * 2, sides + 2);
  for (let ring = 0; ring < 2; ring++) for (let i = 0; i < sides; i++) {
    if (budget.step()) yield;
    const radius = ring ? top : bottom;
    mesh.vertices.push([radius * cosDegrees(i * 360 / sides), radius * sinDegrees(i * 360 / sides), (ring - (center ? 0.5 : 0)) * height]);
  }
  if (bottom > 0) mesh.faces.push({ vertices: Array.from({ length: sides }, (_, i) => sides - i - 1) });
  if (top > 0) mesh.faces.push({ vertices: Array.from({ length: sides }, (_, i) => sides + i) });
  for (let i = 0; i < sides; i++) {
    if (budget.step()) yield;
    const next = (i + 1) % sides;
    mesh.faces.push({ vertices: bottom === 0 ? [i, sides + next, sides + i] : top === 0 ? [i, next, sides + i] : [i, next, sides + next, sides + i] });
  }
  return bottom === 0 || top === 0 ? yield* weldMesh(mesh, budget) : mesh;
}

export function* sphere(radius: number, quality: [number, number, number], budget: GeometryBudget): Generator<void, Mesh> {
  const mesh: Mesh = { dimension: 3, convex: true, vertices: [], faces: [] };
  if (!Number.isFinite(radius) || radius <= 0) return mesh;
  const sides = fragments(radius, ...quality);
  if (!sides) return mesh;
  const rings = Math.ceil(sides / 2);
  // OpenSCAD samples latitudes at half-ring offsets, leaving flat polar caps.
  budget.allocate(sides * rings, (rings - 1) * sides + 2);
  for (let ring = 0; ring < rings; ring++) {
    const latitude = (ring + 0.5) * 180 / rings;
    for (let side = 0; side < sides; side++) {
      if (budget.step()) yield;
      mesh.vertices.push([radius * sinDegrees(latitude) * cosDegrees(side * 360 / sides), radius * sinDegrees(latitude) * sinDegrees(side * 360 / sides), radius * cosDegrees(latitude)]);
    }
  }
  const faces: Face[] = [{ vertices: Array.from({ length: sides }, (_, i) => i) }];
  for (let ring = 0; ring + 1 < rings; ring++) for (let side = 0; side < sides; side++) {
    const next = (side + 1) % sides;
    faces.push({ vertices: [ring * sides + side, (ring + 1) * sides + side, (ring + 1) * sides + next, ring * sides + next] });
  }
  faces.push({ vertices: Array.from({ length: sides }, (_, i) => rings * sides - 1 - i) });
  mesh.faces = faces;
  return mesh;
}
