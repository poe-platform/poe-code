import type { GeometryBudget } from "./geometry-budget.js";
import { collapsedVertices, constructionTolerance, cross, dot, normalize, subtract, triangleCross, type Geometry, type Mesh, type Region, type Vec2, type Vec3 } from "./mesh.js";

export function* hull2(points: Vec2[], budget: GeometryBudget): Generator<void, Region> {
  points.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const half = function* (points: Iterable<Vec2>): Generator<void, Vec2[]> {
    const result: Vec2[] = [];
    for (const c of points) {
      if (budget.step()) yield;
      while (result.length >= 2) {
        const a = result.at(-2)!, b = result.at(-1)!;
        if ((b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]) > 0) break;
        result.pop();
      }
      result.push(c);
    }
    result.pop(); return result;
  };
  const lower = yield* half(points), upper = yield* half([...points].reverse());
  const contour = lower.concat(upper);
  return { dimension: 2, contours: contour.length >= 3 ? [contour] : [] };
}

interface Triangle { indices: [number, number, number]; normal: Vec3; outside: number[] }

function orientation(a: Vec3, b: Vec3, c: Vec3, d: Vec3): number {
  const u = subtract(b, a), v = subtract(c, a), w = subtract(d, a);
  const terms = [u[0] * v[1] * w[2], u[1] * v[2] * w[0], u[2] * v[0] * w[1],
    -u[2] * v[1] * w[0], -u[1] * v[0] * w[2], -u[0] * v[2] * w[1]];
  const determinant = terms.reduce((sum, value) => sum + value, 0);
  if (Number.isFinite(determinant) && Math.abs(determinant) > Number.EPSILON * 32 * terms.reduce((sum, value) => sum + Math.abs(value), 0)) return determinant;
  // Near coplanarity, decide visibility from the original binary coordinates.
  // A rounded normal can put the apex on the opposite side of a thin face.
  const view = new DataView(new ArrayBuffer(8));
  const values = [...a, ...b, ...c, ...d].map(value => {
    view.setFloat64(0, value);
    const bits = view.getBigUint64(0), field = Number((bits >> 52n) & 2047n);
    const mantissa = (bits & ((1n << 52n) - 1n)) | (field ? 1n << 52n : 0n);
    return { mantissa: bits >> 63n ? -mantissa : mantissa, exponent: field ? field - 1075 : -1074 };
  });
  const exponent = Math.min(...values.filter(value => value.mantissa !== 0n).map(value => value.exponent));
  if (!Number.isFinite(exponent)) return 0;
  const exact = values.map(value => value.mantissa ? value.mantissa << BigInt(value.exponent - exponent) : 0n);
  const x = exact.slice(3, 6).map((value, axis) => value - exact[axis]!);
  const y = exact.slice(6, 9).map((value, axis) => value - exact[axis]!);
  const z = exact.slice(9, 12).map((value, axis) => value - exact[axis]!);
  const sign = x[0]! * (y[1]! * z[2]! - y[2]! * z[1]!) + x[1]! * (y[2]! * z[0]! - y[0]! * z[2]!) + x[2]! * (y[0]! * z[1]! - y[1]! * z[0]!);
  return sign > 0n ? 1 : sign < 0n ? -1 : 0;
}

export function* hull3(points: Vec3[], budget: GeometryBudget): Generator<void, Mesh> {
  const empty: Mesh = { dimension: 3, vertices: [], faces: [] };
  if (!points.length) return empty;
  let first = 0;
  for (let i = 1; i < points.length; i++) {
    if (budget.step()) yield;
    if (points[i]![0] < points[first]![0]) first = i;
  }
  const farthest = function* (distance: (index: number) => number): Generator<void, number> {
    let chosen = first, maximum = 0;
    for (let i = 0; i < points.length; i++) {
      if (budget.step()) yield;
      const value = distance(i);
      if (value > maximum) { maximum = value; chosen = i; }
    }
    return chosen;
  };
  const second = yield* farthest(i => Math.hypot(...subtract(points[i]!, points[first]!)));
  const axis = normalize(subtract(points[second]!, points[first]!));
  const third = yield* farthest(i => Math.hypot(...cross(axis, subtract(points[i]!, points[first]!))));
  const normal = normalize(cross(subtract(points[second]!, points[first]!), subtract(points[third]!, points[first]!)));
  const fourth = yield* farthest(i => Math.abs(dot(normal, subtract(points[i]!, points[first]!))));
  const span = Math.hypot(...subtract(points[second]!, points[first]!));
  const epsilon = Math.max(span * 1e-10, ...points[first]!.map(n => Math.abs(n) * Number.EPSILON * 16));
  if (Math.abs(dot(normal, subtract(points[fourth]!, points[first]!))) <= epsilon) {
    if (normal.every(value => value === 0)) {
      const opposite = yield* farthest(i => Math.hypot(...subtract(points[i]!, points[second]!)));
      const vertices = opposite === second ? [points[second]!] : [points[second]!, points[opposite]!];
      budget.allocate(vertices.length, 2);
      collapsedVertices.add(vertices);
      // Degenerate facets keep line/point hulls available to later hulls and
      // mesh exports, while their surface area and solid volume remain zero.
      const last = vertices.length - 1;
      return { dimension: 3, vertices, faces: [{ vertices: [0, 0, last] }, { vertices: [last, last, 0] }] };
    }
    // Drop the coordinate with the largest normal component. The projected
    // hull retains the original 3D vertices, including vertical/slanted planes.
    const dropped = Math.abs(normal[0]) >= Math.abs(normal[1]) && Math.abs(normal[0]) >= Math.abs(normal[2]) ? 0
      : Math.abs(normal[1]) >= Math.abs(normal[2]) ? 1 : 2;
    const originals = new Map<Vec2, Vec3>(), projected: Vec2[] = [];
    for (const point of points) {
      if (budget.step()) yield;
      const flat: Vec2 = dropped === 0 ? [point[1], point[2]] : dropped === 1 ? [point[0], point[2]] : [point[0], point[1]];
      projected.push(flat); originals.set(flat, point);
    }
    if (budget.step(projected.length * Math.ceil(Math.log2(projected.length + 1)))) yield;
    const contour = (yield* hull2(projected, budget)).contours[0];
    if (!contour) return empty;
    budget.allocate(contour.length, 2);
    const vertices = contour.map(point => originals.get(point)!), indices = vertices.map((_, index) => index);
    collapsedVertices.add(vertices);
    return { dimension: 3, vertices, faces: [{ vertices: indices }, { vertices: [...indices].reverse() }] };
  }
  const interior: Vec3 = [0, 0, 0];
  for (const i of [first, second, third, fourth]) for (const axis of [0, 1, 2] as const) interior[axis] += points[i]![axis] / 4;
  const adjacency = new Map<string, Triangle>();
  const triangle = (a: number, b: number, c: number): Triangle => {
    let normal = normalize(triangleCross(points[a]!, points[b]!, points[c]!));
    // Point assignment needs an exterior half-space even when a skinny
    // triangle's rounded normal disagrees with the horizon's edge winding.
    if (dot(normal, subtract(interior, points[a]!)) > 0) normal = [-normal[0], -normal[1], -normal[2]];
    budget.allocate(0, 1);
    const face: Triangle = { indices: [a, b, c], normal, outside: [] };
    adjacency.set(`${a},${b}`, face); adjacency.set(`${b},${c}`, face); adjacency.set(`${c},${a}`, face);
    return face;
  };
  const faces = new Set<Triangle>();
  for (const [a, b, c] of [[first, second, third], [first, fourth, second], [first, third, fourth], [second, fourth, third]] as [number, number, number][]) {
    const normal = cross(subtract(points[b]!, points[a]!), subtract(points[c]!, points[a]!));
    faces.add(dot(normal, subtract(interior, points[a]!)) > 0 ? triangle(a, c, b) : triangle(a, b, c));
  }
  const pending = new Set<Triangle>();
  // Each exterior point belongs to one face it can see. Expanding the hull
  // only revisits points owned by removed faces; interior points are finished.
  const assign = function* (indices: Iterable<number>, candidates: Iterable<Triangle>): Generator<void> {
    for (const i of indices) for (const face of candidates) {
      if (budget.step()) yield;
      // Ownership must agree with expansion's precise visibility predicate.
      // A skinny face's rounded normal can otherwise repeatedly select a
      // coplanar point without removing any face from the hull.
      if (dot(face.normal, subtract(points[i]!, points[face.indices[0]]!)) > epsilon
        && orientation(points[face.indices[0]]!, points[face.indices[1]]!, points[face.indices[2]]!, points[i]!) > 0) {
        face.outside.push(i); pending.add(face); break;
      }
    }
  };
  yield* assign(points.keys(), faces);
  while (pending.size) {
    const selected = pending.values().next().value!;
    let apex = selected.outside[0]!, maximum = -Infinity;
    for (const i of selected.outside) {
      if (budget.step()) yield;
      const distance = dot(selected.normal, subtract(points[i]!, points[selected.indices[0]]!));
      if (distance > maximum) { apex = i; maximum = distance; }
    }
    const horizon = new Map<string, [number, number]>(), orphaned: number[] = [];
    // Faces visible from an exterior point form a connected patch of a convex
    // hull. Walk its neighbors rather than rescanning the entire boundary.
    const frontier = [selected], visited = new Set<Triangle>(), visible: Triangle[] = [];
    while (frontier.length) {
      const face = frontier.pop()!;
      if (visited.has(face)) continue;
      visited.add(face);
      if (budget.step()) yield;
      // Admission uses epsilon, but expansion must remove every visible face.
      // Keeping a slightly visible neighbor can fold the new horizon inward.
      if (orientation(points[face.indices[0]]!, points[face.indices[1]]!, points[face.indices[2]]!, points[apex]!) <= 0) continue;
      visible.push(face);
      for (let side = 0; side < 3; side++) {
        const a = face.indices[side]!, b = face.indices[(side + 1) % 3]!, neighbor = adjacency.get(`${b},${a}`);
        if (neighbor && !visited.has(neighbor)) frontier.push(neighbor);
      }
    }
    for (const face of visible) {
      if (budget.step()) yield;
      faces.delete(face); pending.delete(face);
      for (const i of face.outside) {
        if (budget.step()) yield;
        if (i !== apex) orphaned.push(i);
      }
      for (let side = 0; side < 3; side++) {
        const a = face.indices[side]!, b = face.indices[(side + 1) % 3]!;
        adjacency.delete(`${a},${b}`);
        if (!horizon.delete(`${b},${a}`)) horizon.set(`${a},${b}`, [a, b]);
      }
    }
    const added: Triangle[] = [];
    // Horizon edges already carry the exterior winding. Rechecking against
    // an interior point can reverse a nearly coplanar face through roundoff.
    for (const [a, b] of horizon.values()) { const face = triangle(a, b, apex); faces.add(face); added.push(face); }
    yield* assign(orphaned, added);
  }
  const result: Mesh = { dimension: 3, convex: true, vertices: [], faces: [] }, indices = new Map<number, number>();
  let construction = 0;
  // Admission may discard a point close to the hull. Merging retained facets
  // needs a stricter test: their actual crease remains part of the boundary
  // and can meet a much thinner solid in a subsequent Boolean operation.
  const coplanarTolerance = Math.max(span * Number.EPSILON * 64,
    ...points[first]!.map(n => Math.abs(n) * Number.EPSILON * 16));
  // A flat hull facet can contain many skinny triangles. Reuse one plane for
  // their entire convex boundary instead of clipping against independently
  // rounded triangle normals. Start from the largest triangle in each facet.
  const ordered = [...faces].map(face => ({ face, area: Math.hypot(...cross(
    subtract(points[face.indices[1]]!, points[face.indices[0]]!),
    subtract(points[face.indices[2]]!, points[face.indices[0]]!))) }));
  if (budget.step(ordered.length * Math.ceil(Math.log2(ordered.length + 1)))) yield;
  ordered.sort((a, b) => b.area - a.area);
  const visited = new Set<Triangle>(), boundaries: number[][] = [];
  for (const { face: seed } of ordered) {
    if (visited.has(seed)) continue;
    const group = [seed], boundary = new Map<string, [number, number]>();
    visited.add(seed);
    for (let cursor = 0; cursor < group.length; cursor++) {
      const face = group[cursor]!;
      for (let side = 0; side < 3; side++) {
        if (budget.step(4)) yield;
        const a = face.indices[side]!, b = face.indices[(side + 1) % 3]!;
        if (!boundary.delete(`${b},${a}`)) boundary.set(`${a},${b}`, [a, b]);
        const neighbor = adjacency.get(`${b},${a}`);
        if (!neighbor || visited.has(neighbor) || dot(seed.normal, neighbor.normal) <= 0) continue;
        if (neighbor.indices.every(i => Math.abs(dot(seed.normal, subtract(points[i]!, points[seed.indices[0]]!))) <= coplanarTolerance)) {
          visited.add(neighbor); group.push(neighbor);
        }
      }
    }
    const next = new Map<number, number>();
    for (const [a, b] of boundary.values()) { if (budget.step()) yield; next.set(a, b); }
    const loop: number[] = [], start = next.keys().next().value;
    let current = start;
    while (current !== undefined && next.has(current)) {
      if (budget.step()) yield;
      loop.push(current);
      const following = next.get(current); next.delete(current); current = following;
    }
    if (current === start && loop.length === boundary.size && loop.length >= 3) {
      boundaries.push(loop);
      // Merged facets use an approximate common plane. Retain its comparison
      // accuracy even when the seed's rounded residual happens to cancel.
      if (group.length > 1) construction = Math.max(construction, coplanarTolerance);
      // The hull's admission radius can exceed a later operand's real
      // features. Only the retained facets need construction tolerance;
      // omitted input points do not make the resulting boundary uncertain.
      for (const index of loop) {
        if (budget.step()) yield;
        construction = Math.max(construction, Math.abs(dot(seed.normal, subtract(points[index]!, points[seed.indices[0]]!))));
      }
    }
    else for (const face of group) boundaries.push(face.indices);
  }
  for (const boundary of boundaries) {
    if (budget.step()) yield;
    const vertices: number[] = [];
    for (const i of boundary) {
      let index = indices.get(i);
      if (index === undefined) { budget.allocate(1, 0); index = result.vertices.length; result.vertices.push(points[i]!); indices.set(i, index); }
      vertices.push(index);
    }
    result.faces.push({ vertices });
  }
  if (construction) constructionTolerance.set(result.vertices, construction);
  return result;
}

export function* convexHull(geometries: Geometry[], budget: GeometryBudget): Generator<void, Geometry | undefined> {
  if (!geometries.length) return undefined;
  const dimension = geometries[0]!.dimension;
  if (geometries.some(g => g.dimension !== dimension)) throw new TypeError("Cannot combine 2D and 3D geometry");
  const points2: Vec2[] = [], points3: Vec3[] = [];
  for (const geometry of geometries) {
    if (geometry.dimension === 2) for (const contour of geometry.contours) for (const p of contour) { if (budget.step()) yield; points2.push(p); }
    else for (const p of geometry.vertices) { if (budget.step()) yield; points3.push(p); }
  }
  return dimension === 2 ? yield* hull2(points2, budget) : yield* hull3(points3, budget);
}
