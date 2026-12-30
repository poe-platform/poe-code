import { cross, dot, meshBounds, normalize, subtract, type Color, type Mesh, type Vec3 } from "./mesh.js";
import type { GeometryBudget } from "./geometry-budget.js";

interface Plane { normal: Vec3; distance: number }
interface Polygon { points: Vec3[]; plane: Plane; color?: Color }
interface BspNode { plane?: Plane; polygons: Polygon[]; front?: BspNode; back?: BspNode }
interface Partition { front: Polygon[]; back: Polygon[]; coplanarFront: Polygon[]; coplanarBack: Polygon[] }

function polygonPlane(points: Vec3[]): Plane | undefined {
  const origin = points[0];
  if (!origin) return undefined;
  for (let i = 1; i + 1 < points.length; i++) {
    const normal = normalize(cross(subtract(points[i]!, origin), subtract(points[i + 1]!, origin)));
    if (dot(normal, normal) > 0) return { normal, distance: dot(normal, origin) };
  }
  return undefined;
}

function partition(polygon: Polygon, plane: Plane, epsilon: number, budget: GeometryBudget): Partition {
  const result: Partition = { front: [], back: [], coplanarFront: [], coplanarBack: [] };
  const distances = polygon.points.map(point => dot(plane.normal, point) - plane.distance);
  const sides = distances.map(value => value > epsilon ? 1 : value < -epsilon ? -1 : 0);
  const front = sides.includes(1), back = sides.includes(-1);
  if (!front && !back) {
    (dot(plane.normal, polygon.plane.normal) >= 0 ? result.coplanarFront : result.coplanarBack).push(polygon);
  } else if (!back) result.front.push(polygon);
  else if (!front) result.back.push(polygon);
  else {
    const frontPoints: Vec3[] = [], backPoints: Vec3[] = [];
    for (let i = 0; i < polygon.points.length; i++) {
      const next = (i + 1) % polygon.points.length;
      const point = polygon.points[i]!, endpoint = polygon.points[next]!;
      if (sides[i]! >= 0) frontPoints.push(point);
      if (sides[i]! <= 0) backPoints.push(point);
      if (sides[i]! * sides[next]! < 0) {
        const ratio = distances[i]! / (distances[i]! - distances[next]!);
        const intersection: Vec3 = [point[0] + ratio * (endpoint[0] - point[0]), point[1] + ratio * (endpoint[1] - point[1]), point[2] + ratio * (endpoint[2] - point[2])];
        budget.allocate(1, 0); frontPoints.push(intersection); backPoints.push(intersection);
      }
    }
    if (frontPoints.length >= 3) { budget.allocate(0, 1); result.front.push({ ...polygon, points: frontPoints }); }
    if (backPoints.length >= 3) { budget.allocate(0, 1); result.back.push({ ...polygon, points: backPoints }); }
  }
  return result;
}

function* build(tree: BspNode, polygons: Polygon[], epsilon: number, budget: GeometryBudget): Generator<void> {
  const pending = [{ tree, polygons }];
  while (pending.length) {
    const task = pending.pop()!;
    if (!task.polygons.length) continue;
    task.tree.plane ??= task.polygons[0]!.plane;
    const front: Polygon[] = [], back: Polygon[] = [];
    for (const polygon of task.polygons) {
      if (budget.step(polygon.points.length)) yield;
      const parts = partition(polygon, task.tree.plane, epsilon, budget);
      for (const part of parts.front) front.push(part);
      for (const part of parts.back) back.push(part);
      for (const part of parts.coplanarFront) task.tree.polygons.push(part);
      for (const part of parts.coplanarBack) task.tree.polygons.push(part);
    }
    if (front.length) { task.tree.front ??= { polygons: [] }; pending.push({ tree: task.tree.front, polygons: front }); }
    if (back.length) { task.tree.back ??= { polygons: [] }; pending.push({ tree: task.tree.back, polygons: back }); }
  }
}

function* clip(polygons: Polygon[], tree: BspNode, epsilon: number, budget: GeometryBudget): Generator<void, Polygon[]> {
  const result: Polygon[] = [];
  const pending = [{ polygons, tree }];
  while (pending.length) {
    const task = pending.pop()!;
    if (!task.tree.plane) { for (const polygon of task.polygons) result.push(polygon); continue; }
    const front: Polygon[] = [], back: Polygon[] = [];
    for (const polygon of task.polygons) {
      if (budget.step(polygon.points.length)) yield;
      const parts = partition(polygon, task.tree.plane, epsilon, budget);
      for (const part of parts.front) front.push(part);
      for (const part of parts.coplanarFront) front.push(part);
      for (const part of parts.back) back.push(part);
      for (const part of parts.coplanarBack) back.push(part);
    }
    if (task.tree.front) pending.push({ tree: task.tree.front, polygons: front });
    else for (const polygon of front) result.push(polygon);
    if (task.tree.back) pending.push({ tree: task.tree.back, polygons: back });
  }
  return result;
}

function* nodes(tree: BspNode): Generator<BspNode> {
  const pending = [tree];
  while (pending.length) {
    const node = pending.pop()!; yield node;
    if (node.front) pending.push(node.front);
    if (node.back) pending.push(node.back);
  }
}

function* clipTree(tree: BspNode, other: BspNode, epsilon: number, budget: GeometryBudget): Generator<void> {
  for (const node of nodes(tree)) node.polygons = yield* clip(node.polygons, other, epsilon, budget);
}

function invert(tree: BspNode): void {
  for (const node of nodes(tree)) {
    if (node.plane) node.plane = { normal: [-node.plane.normal[0], -node.plane.normal[1], -node.plane.normal[2]], distance: -node.plane.distance };
    node.polygons = node.polygons.map(polygon => ({ ...polygon, points: [...polygon.points].reverse(), plane: {
      normal: [-polygon.plane.normal[0], -polygon.plane.normal[1], -polygon.plane.normal[2]], distance: -polygon.plane.distance
    } }));
    const front = node.front, back = node.back;
    if (back) node.front = back; else delete node.front;
    if (front) node.back = front; else delete node.back;
  }
}

function allPolygons(tree: BspNode): Polygon[] {
  const result: Polygon[] = [];
  for (const node of nodes(tree)) for (const polygon of node.polygons) result.push(polygon);
  return result;
}

function polygons(mesh: Mesh): Polygon[] {
  const result: Polygon[] = [];
  for (const face of mesh.faces) {
    const points = face.vertices.map(index => mesh.vertices[index]!);
    const plane = polygonPlane(points);
    if (plane) result.push({ points, plane, ...(face.color ? { color: face.color } : {}) });
  }
  return result;
}

export function* booleanMesh(operation: "union" | "difference" | "intersection", left: Mesh, right: Mesh, budget: GeometryBudget): Generator<void, Mesh> {
  if (!left.faces.length) return operation === "union" ? right : left;
  if (!right.faces.length) return operation === "intersection" ? right : left;
  const aBounds = meshBounds(left), bBounds = meshBounds(right);
  const min: Vec3 = [0, 0, 0], max: Vec3 = [0, 0, 0];
  let disjoint = false;
  for (const axis of [0, 1, 2] as const) {
    min[axis] = Math.min(aBounds.min[axis], bBounds.min[axis]); max[axis] = Math.max(aBounds.max[axis], bBounds.max[axis]);
    if (aBounds.max[axis] < bBounds.min[axis] || bBounds.max[axis] < aBounds.min[axis]) disjoint = true;
  }
  if (disjoint && operation !== "union") return operation === "difference" ? left : { dimension: 3, vertices: [], faces: [] };
  if (disjoint) {
    budget.allocate(left.vertices.length + right.vertices.length, left.faces.length + right.faces.length);
    const result: Mesh = { dimension: 3, vertices: [...left.vertices, ...right.vertices], faces: [...left.faces] };
    for (const face of right.faces) {
      if (budget.step(face.vertices.length)) yield;
      result.faces.push({ ...face, vertices: face.vertices.map(i => i + left.vertices.length) });
    }
    return result;
  }
  const scale = Math.max(...subtract(max, min));
  const epsilon = Math.max(scale * 1e-9, ...min.map(value => Math.abs(value) * Number.EPSILON * 16), ...max.map(value => Math.abs(value) * Number.EPSILON * 16));
  const a: BspNode = { polygons: [] }, b: BspNode = { polygons: [] };
  yield* build(a, polygons(left), epsilon, budget); yield* build(b, polygons(right), epsilon, budget);
  if (operation !== "union") invert(a);
  if (operation === "intersection") {
    yield* clipTree(b, a, epsilon, budget); invert(b);
    yield* clipTree(a, b, epsilon, budget); yield* clipTree(b, a, epsilon, budget);
  } else {
    yield* clipTree(a, b, epsilon, budget); yield* clipTree(b, a, epsilon, budget);
    invert(b); yield* clipTree(b, a, epsilon, budget); invert(b);
  }
  yield* build(a, allPolygons(b), epsilon, budget);
  if (operation !== "union") invert(a);
  const result: Mesh = { dimension: 3, vertices: [], faces: [] };
  const vertices = new Map<string, number>();
  for (const node of nodes(a)) for (const polygon of node.polygons) {
    if (budget.step(polygon.points.length)) yield;
    const indices: number[] = [];
    for (const point of polygon.points) {
      const key = point.map((value, axis) => Math.round((value - min[axis]!) / epsilon)).join(",");
      let index = vertices.get(key);
      if (index === undefined) { budget.allocate(1, 0); index = result.vertices.length; vertices.set(key, index); result.vertices.push(point); }
      if (indices.at(-1) !== index) indices.push(index);
    }
    if (indices[0] === indices.at(-1)) indices.pop();
    if (indices.length >= 3) { budget.allocate(0, 1); result.faces.push({ vertices: indices, ...(polygon.color ? { color: polygon.color } : {}) }); }
  }
  return result;
}
