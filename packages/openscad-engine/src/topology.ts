import { cross, dot, meshBounds, normalize, subtract, type Face, type Mesh, type Vec2, type Vec3 } from "./mesh.js";
import type { GeometryBudget } from "./geometry-budget.js";

/** Merge coincident vertices, including extrusion axes and collapsed tips. */
export function* weldMesh(mesh: Mesh, budget: GeometryBudget): Generator<void, Mesh> {
  if (!mesh.vertices.length) return mesh;
  const bounds = meshBounds(mesh);
  const epsilon = Math.max(...subtract(bounds.max, bounds.min).map(n => n * 1e-12), ...bounds.min.map(n => Math.abs(n) * Number.EPSILON * 8), ...bounds.max.map(n => Math.abs(n) * Number.EPSILON * 8));
  if (epsilon === 0) return { dimension: 3, vertices: [], faces: [] };
  const result: Mesh = { ...mesh, vertices: [], faces: [] }, indices: number[] = [], keys = new Map<string, number[]>();
  for (const point of mesh.vertices) {
    if (budget.step(8)) yield;
    // A cell two tolerances wide needs only its nearer neighbor on each
    // axis: the tolerance sphere cannot reach the opposite boundary.
    const coordinates = point.map((n, axis) => (n - bounds.min[axis]!) / (2 * epsilon));
    const cell = coordinates.map(Math.floor), neighbor = coordinates.map((n, axis) => n - cell[axis]! < 0.5 ? -1 : 1);
    let index: number | undefined, nearest = epsilon;
    for (let x = 0; x <= 1; x++) for (let y = 0; y <= 1; y++) for (let z = 0; z <= 1; z++) {
      for (const candidate of keys.get(`${cell[0]! + x * neighbor[0]!},${cell[1]! + y * neighbor[1]!},${cell[2]! + z * neighbor[2]!}`) ?? []) {
        if (budget.step()) yield;
        const distance = Math.hypot(...subtract(point, result.vertices[candidate]!));
        if (distance <= nearest) { nearest = distance; index = candidate; }
      }
    }
    if (index === undefined) {
      budget.allocate(1, 0); index = result.vertices.length; result.vertices.push(point);
      const key = cell.join(","), bucket = keys.get(key) ?? [];
      bucket.push(index); keys.set(key, bucket);
    }
    indices.push(index);
  }
  for (const face of mesh.faces) {
    if (budget.step(face.vertices.length)) yield;
    const vertices: number[] = [];
    for (const index of face.vertices) if (vertices.at(-1) !== indices[index]) vertices.push(indices[index]!);
    if (vertices[0] === vertices.at(-1)) vertices.pop();
    if (new Set(vertices).size >= 3) { budget.allocate(0, 1); result.faces.push({ ...face, vertices }); }
  }
  return result;
}

/** Ear clipping preserves the input boundary of a planar face, including
 * collinear boundary vertices shared with adjacent polyhedron faces. */
export function* triangulateFace(mesh: Mesh, face: Face, budget: GeometryBudget): Generator<void, Face[]> {
  // Clipping and welding can collapse a narrow fragment into an out-and-back
  // edge. Cancel those opposite edges before testing ears; they enclose no area.
  const boundary: number[] = [];
  for (const index of face.vertices) {
    if (budget.step()) yield;
    if (index === boundary.at(-1)) continue;
    if (index === boundary.at(-2)) boundary.pop();
    else boundary.push(index);
  }
  if (boundary.length > 1 && boundary[0] === boundary.at(-1)) boundary.pop();
  let first = 0, last = boundary.length - 1;
  while (last - first >= 2) {
    if (budget.step()) yield;
    if (boundary[first + 1] === boundary[last]) { first++; last--; }
    else if (boundary[first] === boundary[last - 1]) last -= 2;
    else break;
  }
  if (last - first + 1 !== face.vertices.length) face = { ...face, vertices: boundary.slice(first, last + 1) };
  if (face.vertices.length < 3) return [];
  if (face.vertices.length === 3) return [face];
  let normal = [0, 0, 0] as [number, number, number];
  const origin = mesh.vertices[face.vertices[0]!]!;
  for (let i = 1; i + 1 < face.vertices.length; i++) {
    if (budget.step()) yield;
    const n = cross(subtract(mesh.vertices[face.vertices[i]!]!, origin), subtract(mesh.vertices[face.vertices[i + 1]!]!, origin));
    normal = [normal[0] + n[0], normal[1] + n[1], normal[2] + n[2]];
  }
  normal = normalize(normal);
  if (dot(normal, normal) === 0) return [];
  const drop = Math.abs(normal[0]) >= Math.abs(normal[1]) && Math.abs(normal[0]) >= Math.abs(normal[2]) ? 0 : Math.abs(normal[1]) >= Math.abs(normal[2]) ? 1 : 2;
  const axes = drop === 0 ? [1, 2] : drop === 1 ? [2, 0] : [0, 1];
  const points = new Map<number, Vec2>();
  const minimum: Vec2 = [Infinity,Infinity], maximum: Vec2 = [-Infinity,-Infinity];
  for (const index of face.vertices) {
    const p = mesh.vertices[index]!, point: Vec2 = [p[axes[0]!]!, p[axes[1]!]!]; points.set(index, point);
    for (const axis of [0,1] as const) { minimum[axis]=Math.min(minimum[axis],point[axis]); maximum[axis]=Math.max(maximum[axis],point[axis]); }
  }
  // Use the same relative precision as vertex welding. Shared edge points
  // introduced by earlier intersections may differ from their line by a few ulps.
  const tolerance = Math.max(maximum[0]-minimum[0], maximum[1]-minimum[1]) * 1e-12;
  const sign = Math.sign(normal[drop]);
  const turn = (a: number, b: number, c: number): number => {
    const p = points.get(a)!, q = points.get(b)!, r = points.get(c)!;
    const first = (q[0] - p[0]) * (r[1] - p[1]), second = (q[1] - p[1]) * (r[0] - p[0]);
    const value = first - second;
    const error = Number.EPSILON * 16 * (Math.abs(q[0] - p[0]) * (Math.abs(r[1]) + Math.abs(p[1]))
      + Math.abs(r[1] - p[1]) * (Math.abs(q[0]) + Math.abs(p[0]))
      + Math.abs(q[1] - p[1]) * (Math.abs(r[0]) + Math.abs(p[0]))
      + Math.abs(r[0] - p[0]) * (Math.abs(q[1]) + Math.abs(p[1])));
    const edgeError = tolerance * (Math.abs(q[0]-p[0]) + Math.abs(q[1]-p[1]) + Math.abs(r[0]-p[0]) + Math.abs(r[1]-p[1]));
    return Math.abs(value) <= Math.max(error, edgeError) ? 0 : sign * value;
  };
  // Consistent turns through exactly one revolution prove convexity without
  // comparing every edge with every vertex. Requiring the unrounded cross
  // products to agree keeps nearly collinear, ambiguous faces on the existing
  // tolerance-aware path below. Multiple revolutions identify stars.
  const corners: number[] = [];
  for (let i = 0; i < face.vertices.length; i++) {
    if (budget.step()) yield;
    const index = face.vertices[i]!, point = points.get(index)!, next = points.get(face.vertices[(i + 1) % face.vertices.length]!)!;
    if (point[0] !== next[0] || point[1] !== next[1]) corners.push(index);
  }
  let convex = corners.length >= 3, rotation = 0;
  for (let i = 0; i < corners.length && convex; i++) {
    if (budget.step()) yield;
    const a = points.get(corners[i]!)!, b = points.get(corners[(i + 1) % corners.length]!)!, c = points.get(corners[(i + 2) % corners.length]!)!;
    const firstLength = Math.hypot(b[0] - a[0], b[1] - a[1]), secondLength = Math.hypot(c[0] - b[0], c[1] - b[1]);
    const x = (b[0] - a[0]) / firstLength, y = (b[1] - a[1]) / firstLength, u = (c[0] - b[0]) / secondLength, v = (c[1] - b[1]) / secondLength;
    const cross = sign * (x * v - y * u), dot = x * u + y * v;
    if (cross < 0 || cross === 0 && dot < 0) { convex = false; break; }
    rotation += Math.atan2(cross, dot);
  }
  if (convex) {
    if (Math.abs(rotation - 2 * Math.PI) > 1e-7) throw new TypeError("Polyhedron face is self-intersecting or degenerate");
    const result: Face[] = [];
    for (let i = 1; i + 1 < face.vertices.length; i++) {
      if (budget.step()) yield;
      budget.allocate(0, 1); result.push({ ...face, vertices: [face.vertices[0]!, face.vertices[i]!, face.vertices[i + 1]!] });
    }
    return result;
  }
  convex = true;
  for (let i = 0; i < face.vertices.length && convex; i++) {
    const a = face.vertices[i]!, b = face.vertices[(i + 1) % face.vertices.length]!;
    for (const point of face.vertices) {
      if (budget.step()) yield;
      if (turn(a, b, point) < 0) { convex = false; break; }
    }
  }
  const remaining = [...face.vertices], result: Face[] = [];
  while (remaining.length > 3) {
    let removed = false;
    for (let i = 0; i < remaining.length; i++) {
      const a = remaining[(i + remaining.length - 1) % remaining.length]!, b = remaining[i]!, c = remaining[(i + 1) % remaining.length]!;
      if (turn(a, b, c) <= 0) continue;
      let blocked = false;
      for (const p of convex ? [] : remaining) {
        if (budget.step()) yield;
        const point = points.get(p)!;
        // A very thin, slightly nonplanar face can project two boundary
        // vertices to the same corner. That corner does not obstruct an ear.
        if ([a, b, c].some(index => { const corner = points.get(index)!; return point[0] === corner[0] && point[1] === corner[1]; })) continue;
        if (turn(a, b, p) >= 0 && turn(b, c, p) >= 0 && turn(c, a, p) >= 0) { blocked = true; break; }
      }
      if (blocked) continue;
      budget.allocate(0, 1); result.push({ ...face, vertices: [a, b, c] }); remaining.splice(i, 1); removed = true; break;
    }
    if (!removed) {
      // Earlier ears may leave a convex, nearly collinear tail even when
      // the original face was concave. Test the remaining boundary before
      // treating the lack of a positive-area ear as an invalid polygon.
      if (!convex) {
        convex = true;
        for (let i = 0; i < remaining.length && convex; i++) {
          for (const point of remaining) {
            if (budget.step()) yield;
            if (turn(remaining[i]!, remaining[(i + 1) % remaining.length]!, point) < 0) { convex = false; break; }
          }
        }
      }
      if (!convex) throw new TypeError("Polyhedron face is self-intersecting or degenerate");
      // The remaining convex boundary can be collinear within mesh precision.
      // Keep its directed edges even when a triangle has negligible area.
      budget.allocate(0, 1); result.push({ ...face, vertices: remaining.slice(0, 3) }); remaining.splice(1, 1);
    }
  }
  if (remaining.length === 3) { budget.allocate(0, 1); result.push({ ...face, vertices: remaining }); }
  return result;
}

/** BSP fragments can meet at a vertex in the middle of a neighboring edge.
 * Split those edges using existing vertex identities before exposing the mesh. */
export function* conformMesh(mesh: Mesh, budget: GeometryBudget): Generator<void, Mesh> {
  const balances = new Map<string, number>();
  const key = (a: number, b: number): string => `${Math.min(a, b)},${Math.max(a, b)}`;
  for (let pass = 0; ; pass++) {
    balances.clear();
    for (const face of mesh.faces) for (let i = 0; i < face.vertices.length; i++) {
      if (budget.step()) yield;
      const a = face.vertices[i]!, b = face.vertices[(i + 1) % face.vertices.length]!;
      const id = key(a, b); balances.set(id, (balances.get(id) ?? 0) + (a < b ? 1 : -1));
    }
    if ([...balances.values()].every(n => n === 0)) return mesh;
    if (pass === 1) break;
    mesh = yield* weldMesh(mesh, budget);
  }
  const bounds = meshBounds(mesh);
  const epsilon = Math.max(...subtract(bounds.max, bounds.min).map(n => n * 2e-9), ...bounds.min.map(n => Math.abs(n) * Number.EPSILON * 32), ...bounds.max.map(n => Math.abs(n) * Number.EPSILON * 32));
  budget.allocate(mesh.vertices.length, 0);
  const indices = mesh.vertices.map((_, i) => i);
  interface PointGroup { min: Vec3; max: Vec3; first: number; last: number; children?: [PointGroup, PointGroup] }
  const root: PointGroup = { ...bounds, first: 0, last: indices.length }, pending = [root];
  while (pending.length) {
    const group = pending.pop()!;
    if (group.last - group.first <= 8) continue;
    let axis: 0 | 1 | 2 = 0;
    for (const candidate of [1, 2] as const) if (group.max[candidate] - group.min[candidate] > group.max[axis] - group.min[axis]) axis = candidate;
    const middle = group.min[axis] / 2 + group.max[axis] / 2;
    let split = group.first;
    const lower: PointGroup = { min: [Infinity, Infinity, Infinity], max: [-Infinity, -Infinity, -Infinity], first: group.first, last: 0 };
    const upper: PointGroup = { min: [Infinity, Infinity, Infinity], max: [-Infinity, -Infinity, -Infinity], first: 0, last: group.last };
    budget.allocate(4, 0);
    for (let i = group.first; i < group.last; i++) {
      if (budget.step()) yield;
      const point = mesh.vertices[indices[i]!]!, child = point[axis] < middle ? lower : upper;
      for (const coordinate of [0, 1, 2] as const) { child.min[coordinate] = Math.min(child.min[coordinate], point[coordinate]); child.max[coordinate] = Math.max(child.max[coordinate], point[coordinate]); }
      if (child === lower) { [indices[i], indices[split]] = [indices[split]!, indices[i]!]; split++; }
    }
    if (split === group.first || split === group.last) continue;
    lower.last = split; upper.first = split; group.children = [lower, upper]; pending.push(lower, upper);
  }
  const replacements = new Map<string, number[]>(), faces: Face[] = [];
  for (const face of mesh.faces) {
    const vertices: number[] = [];
    for (let i = 0; i < face.vertices.length; i++) {
      if (budget.step()) yield;
      const a = face.vertices[i]!, b = face.vertices[(i + 1) % face.vertices.length]!;
      vertices.push(a);
      if (balances.get(key(a, b)) === 0) continue;
      const id = `${a},${b}`;
      let inserted = replacements.get(id);
      if (!inserted) {
        const start = mesh.vertices[a]!, end = mesh.vertices[b]!, direction = subtract(end, start), length2 = dot(direction, direction);
        const splits: { index: number; t: number }[] = [];
        const candidates = [root];
        while (candidates.length) {
          if (budget.step()) yield;
          const group = candidates.pop()!;
          // A point within tolerance of the segment must belong to a box
          // intersected by that segment after expanding the box by tolerance.
          let enter = 0, leave = 1;
          for (const axis of [0, 1, 2] as const) {
            const min = group.min[axis] - epsilon, max = group.max[axis] + epsilon;
            if (direction[axis] === 0) { if (start[axis] < min || start[axis] > max) { leave = -1; break; } }
            else {
              const first = (min - start[axis]) / direction[axis], last = (max - start[axis]) / direction[axis];
              enter = Math.max(enter, Math.min(first, last)); leave = Math.min(leave, Math.max(first, last));
            }
          }
          if (enter > leave) continue;
          if (group.children) { candidates.push(...group.children); continue; }
          for (let j = group.first; j < group.last; j++) {
            if (budget.step()) yield;
            const index = indices[j]!, point = mesh.vertices[index]!;
            if (index === a || index === b) continue;
            const relative = subtract(point, start), t = dot(relative, direction) / length2;
            if (t <= 0 || t >= 1) continue;
            const distance = Math.hypot(relative[0] - t * direction[0], relative[1] - t * direction[1], relative[2] - t * direction[2]);
            if (distance <= epsilon) splits.push({ index, t });
          }
        }
        splits.sort((a, b) => a.t - b.t); inserted = splits.map(split => split.index);
        budget.allocate(inserted.length, 0); replacements.set(id, inserted); replacements.set(`${b},${a}`, [...inserted].reverse());
      }
      for (const index of inserted) vertices.push(index);
    }
    budget.allocate(0, 1); faces.push({ ...face, vertices });
  }
  return { ...mesh, faces };
}
