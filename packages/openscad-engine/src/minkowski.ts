import { booleanMesh, convexCells } from "./csg.js";
import type { GeometryBudget } from "./geometry-budget.js";
import { hull2, hull3 } from "./hull.js";
import type { Geometry, Mesh, Region, Vec2, Vec3 } from "./mesh.js";
import { quantizeRegion, regionArea, unionRegions } from "./regions.js";
import { decomposeRegion } from "./triangulate.js";

function* convexRegions(region: Region, budget: GeometryBudget): Generator<void, Vec2[][]> {
  if (!region.contours.length) return [];
  if (region.contours.length === 1) {
    const hull = yield* hull2([...region.contours[0]!], budget);
    const area = Math.abs(regionArea(region.contours[0]!));
    if (hull.contours.length && Math.abs(regionArea(hull.contours[0]!) - area) <= area * 1e-10) return hull.contours;
  }
  // Sweep each convex slab once. Triangulation introduces interior fan
  // vertices whose individual Minkowski sums mostly overlap each other.
  const { ys, slabs } = yield* decomposeRegion(region, budget), pieces: Vec2[][] = [];
  for (const slab of slabs) {
    if (budget.step(4)) yield;
    budget.allocate(4, 0);
    pieces.push([[slab.bottom[0], ys[slab.lower]!], [slab.bottom[1], ys[slab.lower]!], [slab.top[1], ys[slab.upper]!], [slab.top[0], ys[slab.upper]!]]);
  }
  return pieces;
}

export function* minkowski(left: Geometry, right: Geometry, budget: GeometryBudget): Generator<void, Geometry> {
  if (left.dimension === 2 && right.dimension === 2) {
    const a = yield* convexRegions(yield* quantizeRegion(left, budget), budget), b = yield* convexRegions(yield* quantizeRegion(right, budget), budget);
    const regions: Region[] = [];
    for (const first of a) for (const second of b) {
      budget.allocate(first.length * second.length, 0);
      const points: Vec2[] = [];
      for (const p of first) for (const q of second) { if (budget.step()) yield; points.push([p[0] + q[0], p[1] + q[1]]); }
      regions.push(yield* hull2(points, budget));
    }
    return yield* quantizeRegion(yield* unionRegions(regions, budget), budget, "intersection");
  }
  if (left.dimension === 3 && right.dimension === 3) {
    // OpenSCAD skips empty solids, but empty 2D regions still erase the sum.
    if (!left.faces.length) return right;
    if (!right.faces.length) return left;
    const a = yield* convexCells(left, budget), b = yield* convexCells(right, budget);
    let level: Mesh[] = [];
    for (const first of a) for (const second of b) {
      budget.allocate(first.length * second.length, 0);
      const points: Vec3[] = [];
      for (const p of first) for (const q of second) { if (budget.step()) yield; points.push([p[0] + q[0], p[1] + q[1], p[2] + q[2]]); }
      level.push(yield* hull3(points, budget));
    }
    while (level.length > 1) {
      const next: Mesh[] = [];
      for (let i = 0; i < level.length; i += 2) {
        const left = level[i]!, right = level[i + 1];
        next.push(right ? yield* booleanMesh("union", left, right, budget) : left);
      }
      level = next;
    }
    return level[0] ?? { dimension: 3, vertices: [], faces: [] };
  }
  throw new TypeError("Cannot combine 2D and 3D geometry");
}
