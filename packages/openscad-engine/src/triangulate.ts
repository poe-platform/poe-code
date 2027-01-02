import type { GeometryBudget } from "./geometry-budget.js";
import type { Mesh, Region, Vec2 } from "./mesh.js";

interface Edge { a: Vec2; b: Vec2 }
interface Slab { lower: number; upper: number; bottom: [number, number]; top: [number, number] }

/** Horizontal decomposition handles concavities, disconnected components and
 * holes together. Shared slab boundaries use identical subdivisions, so cap
 * triangles meet edge-to-edge rather than introducing T-junctions. */
export function* decomposeRegion(region: Region, budget: GeometryBudget): Generator<void, { ys: number[]; levels: Set<number>[]; slabs: Slab[] }> {
  const edges: Edge[] = [], heights = new Set<number>();
  let magnitude = 0, minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
  for (const contour of region.contours) for (let i = 0; i < contour.length; i++) {
    if (budget.step()) yield;
    const a = contour[i]!, b = contour[(i + 1) % contour.length]!;
    heights.add(a[1]); magnitude = Math.max(magnitude, Math.abs(a[0]), Math.abs(a[1]));
    minX = Math.min(minX, a[0]); maxX = Math.max(maxX, a[0]); minY = Math.min(minY, a[1]); maxY = Math.max(maxY, a[1]);
    if (a[1] !== b[1]) edges.push({ a, b });
  }
  if (!edges.length) return { ys: [], levels: [], slabs: [] };
  const epsilon = Math.max((maxX - minX) * 1e-12, (maxY - minY) * 1e-12, magnitude * Number.EPSILON * 8);
  const ys: number[] = [], levelIndex = new Map<number, number>();
  for (const y of [...heights].sort((a, b) => a - b)) {
    if (budget.step()) yield;
    if (!ys.length || y - ys.at(-1)! > epsilon) ys.push(y);
    levelIndex.set(y, ys.length - 1);
  }
  // Levels closer than the geometry tolerance must share a slab boundary;
  // otherwise their collapsed triangles can overwrite real perimeter edges.
  const starts: number[][] = ys.map(() => []);
  for (let i = 0; i < edges.length; i++) {
    if (budget.step()) yield;
    const edge = edges[i]!, a = levelIndex.get(edge.a[1])!, b = levelIndex.get(edge.b[1])!;
    edge.a = [edge.a[0], ys[a]!];
    edge.b = [edge.b[0], ys[b]!];
    if (a !== b) starts[Math.min(a, b)]!.push(i);
  }
  const levels = ys.map(() => new Set<number>()), slabs: Slab[] = [];
  for (const contour of region.contours) for (const [x, y] of contour) levels[levelIndex.get(y)!]!.add(x);
  const xAt = (edge: Edge, y: number): number => {
    if (y === edge.a[1]) return edge.a[0];
    if (y === edge.b[1]) return edge.b[0];
    return edge.a[0] + (y - edge.a[1]) * (edge.b[0] - edge.a[0]) / (edge.b[1] - edge.a[1]);
  };
  const crossing = new Set<number>();
  let previous = new Map<string, Slab>();
  for (let i = 0; i + 1 < ys.length; i++) {
    const next = new Map<string, Slab>();
    for (const index of starts[i]!) {
      if (budget.step()) yield;
      crossing.add(index);
    }
    const y = (ys[i]! + ys[i + 1]!) / 2, active: number[] = [];
    // Each edge enters once and is discarded at its first noncrossing slab.
    // Edges above this slab have not entered the sweep yet.
    for (const index of crossing) {
      if (budget.step()) yield;
      const edge = edges[index]!;
      if ((edge.a[1] > y) !== (edge.b[1] > y)) active.push(index);
      else crossing.delete(index);
    }
    active.sort((a, b) => xAt(edges[a]!, y) - xAt(edges[b]!, y) || a - b);
    if (active.length % 2) throw new Error("Polygon has an unpaired boundary");
    for (let j = 0; j < active.length; j += 2) {
      const a = edges[active[j]!]!, b = edges[active[j + 1]!]!;
      const bottom: [number, number] = [xAt(a, ys[i]!), xAt(b, ys[i]!)];
      const top: [number, number] = [xAt(a, ys[i + 1]!), xAt(b, ys[i + 1]!)];
      if (bottom[1] - bottom[0] <= epsilon && top[1] - top[0] <= epsilon) continue;
      // An event elsewhere in the region does not change this trapezoid.
      // Extend it while both boundary edges remain the same, instead of
      // propagating every glyph or hole's heights across the whole profile.
      const key = `${active[j]},${active[j + 1]}`;
      let slab = previous.get(key);
      if (slab) { slab.upper = i + 1; slab.top = top; }
      else {
        budget.allocate(4, 0);
        slab = { lower: i, upper: i + 1, bottom, top }; slabs.push(slab);
      }
      next.set(key, slab);
    }
    previous = next;
  }
  return { ys, levels, slabs };
}

export function* triangulateRegion(region: Region, budget: GeometryBudget): Generator<void, Mesh> {
  const mesh: Mesh = { dimension: 3, vertices: [], faces: [] };
  const { ys, levels, slabs } = yield* decomposeRegion(region, budget);
  for (const slab of slabs) {
    if (budget.step()) yield;
    for (const x of slab.bottom) levels[slab.lower]!.add(x);
    for (const x of slab.top) levels[slab.upper]!.add(x);
  }
  const cuts = levels.map(level => [...level].sort((a, b) => a - b));
  const indices = new Map<string, number>();
  const vertex = (x: number, y: number): number => {
    const key = `${x},${y}`;
    let index = indices.get(key);
    if (index === undefined) { budget.allocate(1, 0); index = mesh.vertices.length; indices.set(key, index); mesh.vertices.push([x, y, 0]); }
    return index;
  };
  for (const slab of slabs) {
    const boundary: number[] = [];
    const lower = cuts[slab.lower]!, upper = cuts[slab.upper]!;
    // Every slab endpoint is already in the shared cut list. Use its exact
    // interval and coordinates: expanding by epsilon can admit a neighboring
    // slab's cuts and create overlapping fans at a narrow notch.
    let lo = 0, hi = lower.length;
    while (lo < hi) {
      if (budget.step()) yield;
      const mid = Math.floor((lo + hi) / 2);
      if (lower[mid]! < slab.bottom[0]) lo = mid + 1;
      else hi = mid;
    }
    for (let i = lo; i < lower.length && lower[i]! <= slab.bottom[1]; i++) {
      if (budget.step()) yield;
      boundary.push(vertex(lower[i]!, ys[slab.lower]!));
    }
    // Find the first excluded upper cut, then walk the shared cuts backwards.
    lo = 0; hi = upper.length;
    while (lo < hi) {
      if (budget.step()) yield;
      const mid = Math.floor((lo + hi) / 2);
      if (upper[mid]! <= slab.top[1]) lo = mid + 1;
      else hi = mid;
    }
    for (let i = lo - 1; i >= 0 && upper[i]! >= slab.top[0]; i--) {
      if (budget.step()) yield;
      boundary.push(vertex(upper[i]!, ys[slab.upper]!));
    }
    const center = vertex((slab.bottom[0] + slab.bottom[1] + slab.top[0] + slab.top[1]) / 4, (ys[slab.lower]! + ys[slab.upper]!) / 2);
    for (let i = 0; i < boundary.length; i++) {
      const a = boundary[i]!, b = boundary[(i + 1) % boundary.length]!;
      if (a === b) continue;
      budget.allocate(0, 1); mesh.faces.push({ vertices: [center, a, b], ...(region.color ? { color: region.color } : {}) });
    }
  }
  return mesh;
}

export function* boundaryEdges(mesh: Mesh, budget: GeometryBudget): Generator<void, [number, number][]> {
  const edges = new Map<string, [number, number]>();
  for (const face of mesh.faces) for (let i = 0; i < face.vertices.length; i++) {
    if (budget.step()) yield;
    const a = face.vertices[i]!, b = face.vertices[(i + 1) % face.vertices.length]!;
    if (!edges.delete(`${b},${a}`)) edges.set(`${a},${b}`, [a, b]);
  }
  return [...edges.values()];
}
