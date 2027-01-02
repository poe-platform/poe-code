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

function* convexSum2(first: Vec2[], second: Vec2[], budget: GeometryBudget): Generator<void, Region> {
  // A convex sum merges the two boundaries in edge-angle order. Interior
  // vertex pairs cannot contribute to its hull and need not be allocated.
  const starts: number[] = [];
  for (const polygon of [first, second]) {
    let start = 0;
    for (let i = 1; i < polygon.length; i++) {
      if (budget.step()) yield;
      const point = polygon[i]!, lowest = polygon[start]!;
      if (point[1] < lowest[1] || point[1] === lowest[1] && point[0] < lowest[0]) start = i;
    }
    starts.push(start);
  }
  budget.allocate(first.length + second.length, 0);
  const points: Vec2[] = [];
  let i = 0, j = 0;
  while (i < first.length || j < second.length) {
    if (budget.step()) yield;
    const p = first[(starts[0]! + i) % first.length]!, q = second[(starts[1]! + j) % second.length]!;
    points.push([p[0] + q[0], p[1] + q[1]]);
    if (i === first.length) { j++; continue; }
    if (j === second.length) { i++; continue; }
    const nextP = first[(starts[0]! + i + 1) % first.length]!, nextQ = second[(starts[1]! + j + 1) % second.length]!;
    const ax = nextP[0] - p[0], ay = nextP[1] - p[1], bx = nextQ[0] - q[0], by = nextQ[1] - q[1];
    // A triangular slab can repeat its tip. Skip its zero-length edge
    // without consuming an edge from the other polygon.
    if (ax === 0 && ay === 0) { i++; continue; }
    if (bx === 0 && by === 0) { j++; continue; }
    const halfA = ay < 0 || ay === 0 && ax < 0 ? 1 : 0, halfB = by < 0 || by === 0 && bx < 0 ? 1 : 0;
    const order = halfB - halfA || ax * by - ay * bx;
    if (order >= 0) i++;
    if (order <= 0) j++;
  }
  return yield* hull2(points, budget);
}

function* convexSum3(first: Vec3[], second: Vec3[], budget: GeometryBudget): Generator<void, Mesh> {
  const levels: Map<number, Vec2[]>[] = [];
  for (const cell of [first, second]) {
    const groups = new Map<number, Vec2[]>();
    budget.allocate(cell.length, 0);
    for (const [x, y, z] of cell) {
      if (budget.step()) yield;
      let points = groups.get(z);
      if (!points) { points = []; groups.set(z, points); }
      points.push([x, y]);
    }
    levels.push(groups);
  }
  const points: Vec3[] = [], a = levels[0]!, b = levels[1]!;
  if (first.length * b.size + second.length * a.size < first.length * second.length) {
    // Each equal-height group is planar. Replacing its pair sums by their
    // convex boundary preserves the final 3D hull, while discarding interior
    // pairs before they consume the geometry budget.
    for (const groups of levels) for (const [z, points] of groups) {
      const hull = yield* hull2(points, budget);
      groups.set(z, hull.contours[0] ?? [points[0]!, points.at(-1)!]);
    }
    for (const [z, first] of a) for (const [w, second] of b) {
      if (first.length >= 3 && second.length >= 3) {
        const sum = yield* convexSum2(first, second, budget), contour = sum.contours[0];
        if (contour) {
          budget.allocate(contour.length, 0);
          for (const [x, y] of contour) { if (budget.step()) yield; points.push([x, y, z + w]); }
          continue;
        }
      }
      budget.allocate(first.length * second.length, 0);
      for (const p of first) for (const q of second) { if (budget.step()) yield; points.push([p[0] + q[0], p[1] + q[1], z + w]); }
    }
  } else {
    budget.allocate(first.length * second.length, 0);
    for (const p of first) for (const q of second) { if (budget.step()) yield; points.push([p[0] + q[0], p[1] + q[1], p[2] + q[2]]); }
  }
  return yield* hull3(points, budget);
}

export function* minkowski(left: Geometry, right: Geometry, budget: GeometryBudget): Generator<void, Geometry> {
  if (left.dimension === 2 && right.dimension === 2) {
    const a = yield* convexRegions(yield* quantizeRegion(left, budget), budget), b = yield* convexRegions(yield* quantizeRegion(right, budget), budget);
    const regions: Region[] = [];
    for (const first of a) for (const second of b) {
      regions.push(yield* convexSum2(first, second, budget));
    }
    return yield* quantizeRegion(yield* unionRegions(regions, budget), budget, "intersection");
  }
  if (left.dimension === 3 && right.dimension === 3) {
    // OpenSCAD skips empty solids, but empty 2D regions still erase the sum.
    if (!left.faces.length) return right;
    if (!right.faces.length) return left;
    const a = yield* convexCells(left, budget), b = yield* convexCells(right, budget);
    let level: Mesh[] = [];
    for (const first of a) for (const second of b) level.push(yield* convexSum3(first, second, budget));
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
