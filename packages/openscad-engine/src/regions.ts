import type { GeometryBudget } from "./geometry-budget.js";
import type { Matrix, Region, Vec2 } from "./mesh.js";
import { exactIntersection } from "./segment-intersection.js";
import { exactBooleanRegion } from "./exact-regions.js";

// Regions built inside the engine are immutable. Reuse only normalization
// results whose final rounding/cleanup left the arranged boundary unchanged.
const quantizedRegions = new WeakSet<Region>();

interface Segment { a: Vec2; b: Vec2; cuts: { t: number; point: Vec2 }[] }
interface WindingIndex { min: number; max: number; right: number; edges?: Segment[]; children?: [WindingIndex, WindingIndex] }
const cross = (a: Vec2, b: Vec2): number => a[0] * b[1] - a[1] * b[0];
const subtract = (a: Vec2, b: Vec2): Vec2 => [a[0] - b[0], a[1] - b[1]];
const pointAt = (segment: Segment, t: number): Vec2 => [segment.a[0] + (segment.b[0] - segment.a[0]) * t, segment.a[1] + (segment.b[1] - segment.a[1]) * t];

/** Inputs round onto a 2^-27 grid with ties away from zero. General Boolean
 * intersections truncate; horizontal scanline crossings round their X. */
export function roundPlanarCoordinate(value: number, rounding: "nearest" | "intersection" = "nearest"): number {
  const round = rounding === "intersection" ? Math.trunc : Math.round;
  return Math.abs(value) < 2 ** 26 ? Math.sign(value) * round(Math.abs(value) * 2 ** 27) / 2 ** 27 || 0 : value;
}

export function* quantizeRegion(region: Region, budget: GeometryBudget, rounding: "nearest" | "intersection" = "nearest"): Generator<void, Region> {
  if (budget.step()) yield;
  if (quantizedRegions.has(region)) return region;
  const contours: Vec2[][] = [];
  for (const contour of region.contours) {
    budget.allocate(contour.length, 0);
    const points: Vec2[] = [];
    for (const [i, point] of contour.entries()) {
      if (budget.step()) yield;
      const horizontal = point[1] === contour[(i + 1) % contour.length]![1]
        || point[1] === contour[(i + contour.length - 1) % contour.length]![1];
      points.push([roundPlanarCoordinate(point[0], horizontal ? "nearest" : rounding), roundPlanarCoordinate(point[1], rounding)]);
    }
    contours.push(points);
  }
  // Rounding can collapse narrow contours or make separate boundaries touch.
  const normalized = yield* booleanRegion("union", { ...region, contours }, { dimension: 2, contours: [] }, budget);
  // Native boundary probes put the cleanup distance at 1.1415 grid units.
  // Revisit only neighbours of removed vertices, keeping cleanup linear.
  const cleaned: Vec2[][] = [], tolerance = (1.1415 / 2 ** 27) ** 2;
  let stable = true;
  for (const boundary of normalized.contours) {
    budget.allocate(boundary.length * 4, 0);
    const contour: Vec2[] = [];
    for (const [i, point] of boundary.entries()) {
      if (budget.step()) yield;
      const horizontal = point[1] === boundary[(i + 1) % boundary.length]![1]
        || point[1] === boundary[(i + boundary.length - 1) % boundary.length]![1];
      const rounded: Vec2 = [roundPlanarCoordinate(point[0], horizontal ? "nearest" : "intersection"), roundPlanarCoordinate(point[1], "intersection")];
      stable &&= rounded[0] === point[0] && rounded[1] === point[1];
      contour.push(rounded);
    }
    const previous = contour.map((_, i) => (i + contour.length - 1) % contour.length);
    const next = contour.map((_, i) => (i + 1) % contour.length);
    const pending = contour.map((_, i) => i);
    let remaining = contour.length;
    for (let cursor = 0; cursor < pending.length && remaining >= 3; cursor++) {
      if (budget.step()) yield;
      const i = pending[cursor]!;
      if (previous[i] === -1) continue;
      const a = contour[previous[i]!]!, b = contour[i]!, c = contour[next[i]!]!;
      const distance = (a: Vec2, b: Vec2): number => (a[0] - b[0]) ** 2 + (a[1] - b[1]) ** 2;
      let remove: number | undefined;
      if (distance(b, c) <= tolerance) remove = next[i]!;
      else {
        // Measure against the longest side, including backtracking spikes.
        // Projecting onto the short neighbour-to-neighbour segment amplifies
        // rounding and leaves long, nearly zero-width edges in the boundary.
        const length = Math.max(distance(a, b), distance(b, c), distance(a, c));
        const area = cross(subtract(b, a), subtract(c, a));
        if (Math.abs(area) <= Math.sqrt(tolerance * length)) remove = i;
      }
      if (remove === undefined) continue;
      stable = false;
      const before = previous[remove]!, after = next[remove]!;
      next[before] = after; previous[after] = before; previous[remove] = -1; remaining--;
      budget.allocate(2, 0); pending.push(before, after);
    }
    if (remaining < 3) continue;
    const points: Vec2[] = [], start = previous.findIndex(i => i !== -1);
    let current = start;
    do { if (budget.step()) yield; points.push(contour[current]!); current = next[current]!; } while (current !== start);
    cleaned.push(points);
  }
  const result = { ...normalized, contours: cleaned };
  if (stable) quantizedRegions.add(result);
  return result;
}

export function regionArea(contour: readonly Vec2[]): number {
  let area = 0;
  const origin = contour[0];
  if (!origin) return 0;
  for (let i = 1; i + 1 < contour.length; i++) area += cross(subtract(contour[i]!, origin), subtract(contour[i + 1]!, origin)) / 2;
  return area;
}

function* windingIndex(edges: Segment[], budget: GeometryBudget): Generator<void, WindingIndex> {
  if (edges.length <= 8) return { min: -Infinity, max: Infinity, right: Infinity, edges };
  if (budget.step(edges.length * Math.ceil(Math.log2(edges.length + 1)))) yield;
  edges.sort((a, b) => a.a[1] + a.b[1] - b.a[1] - b.b[1]);
  function* build(start: number, end: number): Generator<void, WindingIndex> {
    budget.allocate(1, 0);
    let min = Infinity, max = -Infinity, right = -Infinity;
    for (let i = start; i < end; i++) {
      if (budget.step()) yield;
      min = Math.min(min, edges[i]!.a[1], edges[i]!.b[1]);
      max = Math.max(max, edges[i]!.a[1], edges[i]!.b[1]);
      right = Math.max(right, edges[i]!.a[0], edges[i]!.b[0]);
    }
    if (end - start <= 8) return { min, max, right, edges: edges.slice(start, end) };
    const middle = (start + end) >>> 1;
    return { min, max, right, children: [yield* build(start, middle), yield* build(middle, end)] };
  }
  return yield* build(0, edges.length);
}

function* contains(index: WindingIndex, point: Vec2, direction: Vec2, budget: GeometryBudget, fillRule: "evenodd" | "nonzero"): Generator<void, boolean> {
  let winding = 0;
  const pending = [index];
  while (pending.length) {
    const group = pending.pop()!;
    const margin = Number.EPSILON * 16 * (Math.max(Math.abs(group.min), Math.abs(group.max)) + Math.abs(point[1]));
    // Keep endpoint rounding inside the query interval. The leaf predicate
    // still decides which side of a coincident vertex the infinitesimal takes.
    if (group.min > group.max || point[1] < group.min - margin || point[1] > group.max + margin) continue;
    const horizontalMargin = Number.EPSILON * 16 * (Math.abs(group.right) + Math.abs(point[0]));
    if (point[0] > group.right + horizontalMargin) continue;
    if (group.children) { if (budget.step()) yield; pending.push(...group.children); continue; }
    for (const { a, b } of group.edges!) {
      if (budget.step()) yield;
      const above = (y: number): boolean => Math.abs(y - point[1]) <= Number.EPSILON * 16 * (Math.abs(y) + Math.abs(point[1])) ? direction[1] < 0 : y > point[1];
      if (above(a[1]) === above(b[1])) continue;
      const u = subtract(b, a), w = subtract(point, a), orientation = cross(u, w);
      const roundoff = Number.EPSILON * 16 * (Math.abs(u[0]) * (Math.abs(point[1]) + Math.abs(a[1])) + Math.abs(u[1]) * (Math.abs(point[0]) + Math.abs(a[0])));
      // Classify p + infinitesimal * direction. A fixed offset can cross an
      // unrelated edge and erase narrow features at nearly tangent intersections.
      const side = Math.abs(orientation) <= roundoff ? cross(u, direction) : orientation;
      if (u[1] > 0 ? side > 0 : side < 0) winding += u[1] > 0 ? 1 : -1;
    }
  }
  return fillRule === "nonzero" ? winding !== 0 : winding % 2 !== 0;
}

/** Merge nearby regions in a balanced tree so early unions stay small. */
export function* unionRegions(regions: Region[], budget: GeometryBudget): Generator<void, Region> {
  const items: { region: Region; min: Vec2; max: Vec2 }[] = [];
  for (const region of regions) {
    const min: Vec2 = [Infinity, Infinity], max: Vec2 = [-Infinity, -Infinity];
    for (const contour of region.contours) for (const point of contour) {
      if (budget.step()) yield;
      for (const axis of [0, 1] as const) {
        min[axis] = Math.min(min[axis], point[axis]); max[axis] = Math.max(max[axis], point[axis]);
      }
    }
    if (min[0] <= max[0]) items.push({ region, min, max });
  }
  if (budget.step(items.length * Math.ceil(Math.log2(items.length + 1)))) yield;
  items.sort((a, b) => a.min[0] + a.max[0] - b.min[0] - b.max[0]);
  let level = items;
  while (level.length > 1) {
    const next: typeof items = [];
    for (let i = 0; i < level.length; i += 2) {
      const a = level[i]!, b = level[i + 1];
      if (!b) { next.push(a); continue; }
      if (budget.step()) yield;
      // Already normalized regions can be joined across a strict gap on either
      // axis. Touching and nested bounds still need the boolean operation.
      const region: Region = a.max[0] < b.min[0] || b.max[0] < a.min[0] || a.max[1] < b.min[1] || b.max[1] < a.min[1]
        ? { ...a.region, contours: [...a.region.contours, ...b.region.contours] }
        : yield* booleanRegion("union", a.region, b.region, budget);
      next.push({ region,
        min: [Math.min(a.min[0], b.min[0]), Math.min(a.min[1], b.min[1])],
        max: [Math.max(a.max[0], b.max[0]), Math.max(a.max[1], b.max[1])]
      });
    }
    level = next;
  }
  return level[0]?.region ?? { dimension: 2, contours: [] };
}

/** Split the planar arrangement, retaining edges separating filled and empty space.
 * Output paths have material on the left. Fonts use nonzero winding; SCAD
 * polygons use even-odd filling, independent of the input path orientations. */
export function* booleanRegion(operation: "union" | "difference" | "intersection", left: Region, right: Region, budget: GeometryBudget, fillRule: "evenodd" | "nonzero" = "evenodd"): Generator<void, Region> {
  const items: { contour: Vec2[]; side: number; index: number; min: Vec2; max: Vec2 }[] = [];
  const min: Vec2 = [Infinity, Infinity], max: Vec2 = [-Infinity, -Infinity];
  for (const [side, region] of [left, right].entries()) for (const contour of region.contours) {
    if (budget.step()) yield;
    if (!contour.length) continue;
    budget.allocate(2, 0);
    const low: Vec2 = [Infinity, Infinity], high: Vec2 = [-Infinity, -Infinity];
    for (const point of contour) {
      if (budget.step()) yield;
      if (!point.every(Number.isFinite)) throw new TypeError("polygon points must be finite");
      for (const axis of [0, 1] as const) {
        low[axis] = Math.min(low[axis], point[axis]); high[axis] = Math.max(high[axis], point[axis]);
        min[axis] = Math.min(min[axis], point[axis]); max[axis] = Math.max(max[axis], point[axis]);
      }
    }
    items.push({ contour, side, index: items.length, min: low, max: high });
  }
  if (!items.length) return { dimension: 2, contours: [] };
  const epsilon = Math.max((max[0] - min[0]) * 1e-10, (max[1] - min[1]) * 1e-10, ...min.map(n => Math.abs(n) * Number.EPSILON * 16), ...max.map(n => Math.abs(n) * Number.EPSILON * 16));
  // First split at axis gaps; this keeps long rows/columns linear after sorting.
  let groups = [items];
  for (const axis of [0, 1] as const) {
    const next: typeof groups = [];
    for (const group of groups) {
      if (budget.step(group.length * Math.ceil(Math.log2(group.length + 1)))) yield;
      group.sort((a, b) => a.min[axis] - b.min[axis]);
      let end = -Infinity, part: typeof items = [];
      for (const item of group) {
        if (budget.step()) yield;
        if (item.min[axis] - end > epsilon && part.length) { next.push(part); part = []; }
        part.push(item); end = Math.max(end, item.max[axis]);
      }
      next.push(part);
    }
    groups = next;
  }
  // Contours interact only when their boxes overlap on both axes. Axis-only
  // partitions miss disjoint islands whose projections interleave (for
  // example letters arranged in a spiral). Keep holes and touching boxes in
  // the same connected component, with the original tolerance/grid origin.
  budget.allocate(items.length * 2, 0);
  const parents = items.map((_, i) => i), sizes = items.map(() => 1);
  function* root(index: number): Generator<void, number> {
    while (parents[index] !== index) {
      if (budget.step()) yield;
      parents[index] = parents[parents[index]!]!;
      index = parents[index]!;
    }
    return index;
  }
  const separated: typeof groups = [];
  for (const group of groups) {
    if (group.length === 1) { separated.push(group); continue; }
    if (budget.step(group.length * Math.ceil(Math.log2(group.length + 1)))) yield;
    group.sort((a, b) => a.min[0] - b.min[0]);
    for (let i = 0; i < group.length; i++) for (let j = i + 1; j < group.length; j++) {
      if (budget.step()) yield;
      const a = group[i]!, b = group[j]!;
      if (b.min[0] - a.max[0] > epsilon) break;
      if (b.min[1] - a.max[1] > epsilon || a.min[1] - b.max[1] > epsilon) continue;
      let first = yield* root(a.index), second = yield* root(b.index);
      if (first === second) continue;
      if (sizes[first]! < sizes[second]!) [first, second] = [second, first];
      parents[second] = first; sizes[first]! += sizes[second]!;
    }
    const components = new Map<number, typeof items>();
    for (const item of group) {
      if (budget.step()) yield;
      const id = yield* root(item.index), group = components.get(id) ?? [];
      group.push(item); components.set(id, group);
    }
    for (const component of components.values()) { if (budget.step()) yield; separated.push(component); }
  }
  groups = separated;
  const contours: Vec2[][] = [];
  for (const group of groups) {
    if (budget.step(group.length * Math.ceil(Math.log2(group.length + 1)))) yield;
    group.sort((a, b) => a.index - b.index);
    const a: Region = { dimension: 2, contours: [] }, b: Region = { dimension: 2, contours: [] };
    for (const item of group) {
      if (budget.step()) yield;
      (item.side === 0 ? a : b).contours.push(item.contour);
    }
    const result = yield* arrangeRegion(operation, a, b, budget, fillRule, min, epsilon);
    for (const contour of result.contours) { if (budget.step()) yield; contours.push(contour); }
  }
  return { dimension: 2, contours, ...(left.color ? { color: left.color } : {}) };
}

function* arrangeRegion(operation: "union" | "difference" | "intersection", left: Region, right: Region, budget: GeometryBudget, fillRule: "evenodd" | "nonzero", min: Vec2, epsilon: number): Generator<void, Region> {
  const vertices: Vec2[] = [], vertexIds = new Map<string, number[]>();
  const vertex = (point: Vec2): number => {
    const x = Math.floor((point[0] - min[0]) / epsilon), y = Math.floor((point[1] - min[1]) / epsilon);
    let nearest: number | undefined, distance = epsilon;
    // Quantization alone separates arbitrarily close points at cell boundaries.
    for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) {
      for (const id of vertexIds.get(`${x + dx},${y + dy}`) ?? []) {
        const candidate = vertices[id]!, separation = Math.hypot(point[0] - candidate[0], point[1] - candidate[1]);
        if (separation <= distance) { nearest = id; distance = separation; }
      }
    }
    if (nearest !== undefined) return nearest;
    budget.allocate(1, 0);
    const id = vertices.length, key = `${x},${y}`, bucket = vertexIds.get(key) ?? [];
    vertices.push(point); bucket.push(id); vertexIds.set(key, bucket);
    return id;
  };
  const snapped: Region[] = [];
  for (const region of [left, right]) {
    const contours: Vec2[][] = [];
    for (const contour of region.contours) {
      const points: Vec2[] = [];
      for (const point of contour) { if (budget.step()) yield; points.push(vertices[vertex(point)]!); }
      contours.push(points);
    }
    snapped.push({ ...region, contours });
  }
  left = snapped[0]!; right = snapped[1]!;
  const segments: Segment[] = [], operands: Segment[][] = [[], []];
  for (const [side, region] of [left, right].entries()) for (const contour of region.contours) for (let i = 0; i < contour.length; i++) {
    if (budget.step()) yield;
    const a = contour[i]!, b = contour[(i + 1) % contour.length]!;
    if (a[0] !== b[0] || a[1] !== b[1]) {
      budget.allocate(2, 0);
      const segment = { a, b, cuts: [{ t: 0, point: a }, { t: 1, point: b }] };
      segments.push(segment); operands[side]!.push(segment);
    }
  }
  const addCut = (segment: Segment, t: number, point: Vec2): void => {
    const distance = epsilon / Math.hypot(segment.b[0] - segment.a[0], segment.b[1] - segment.a[1]);
    if (t > distance && t < 1 - distance) { budget.allocate(1, 0); segment.cuts.push({ t, point }); }
  };
  budget.allocate(segments.length, 0);
  const ordered = segments.map((segment, index) => ({ segment, index, min: Math.min(segment.a[0], segment.b[0]), max: Math.max(segment.a[0], segment.b[0]), low: Math.min(segment.a[1], segment.b[1]), high: Math.max(segment.a[1], segment.b[1]) }));
  if (budget.step(ordered.length * Math.ceil(Math.log2(ordered.length + 1)))) yield;
  ordered.sort((a, b) => a.min - b.min);
  for (let i = 0; i < ordered.length; i++) for (let j = i + 1; j < ordered.length; j++) {
    if (budget.step()) yield;
    const first = ordered[i]!, second = ordered[j]!;
    if (second.min - first.max > epsilon) break;
    if (second.low - first.high > epsilon || first.low - second.high > epsilon) continue;
    const a = first.index < second.index ? first.segment : second.segment, b = first.index < second.index ? second.segment : first.segment, u = subtract(a.b, a.a), v = subtract(b.b, b.a), w = subtract(b.a, a.a);
    const denominator = cross(u, v);
    if (Math.abs(denominator) > epsilon * Math.max(Math.hypot(...u), Math.hypot(...v))) {
      const error = Number.EPSILON * 16 * (Math.abs(u[0] * v[1]) + Math.abs(u[1] * v[0]));
      let parameters: [number, number];
      if (Math.abs(denominator) * epsilon > error * Math.max(Math.hypot(...u), Math.hypot(...v))) {
        parameters = [cross(w, v) / denominator, cross(w, u) / denominator];
      } else {
        if (budget.step(128)) yield;
        const exact = exactIntersection(a.a, a.b, b.a, b.b);
        if (!exact) continue;
        parameters = exact;
      }
      const [t, s] = parameters;
      if (t >= 0 && t <= 1 && s >= 0 && s <= 1) {
        const point = t === 0 ? [...a.a] as Vec2 : t === 1 ? [...a.b] as Vec2
          : s === 0 ? [...b.a] as Vec2 : s === 1 ? [...b.b] as Vec2 : pointAt(a, t);
        // Both edges share one intersection. Constant coordinates are exact:
        // interpolating the other edge can move a clipping boundary across zero.
        for (const axis of [0, 1] as const) {
          if (a.a[axis] === a.b[axis]) point[axis] = a.a[axis];
          else if (b.a[axis] === b.b[axis]) point[axis] = b.a[axis];
        }
        addCut(a, t, point); addCut(b, s, point);
      }
    } else if (Math.abs(cross(w, u)) <= epsilon * Math.hypot(...u)) {
      const axis = Math.abs(u[0]) > Math.abs(u[1]) ? 0 : 1;
      if (u[axis]) for (const point of [b.a, b.b]) addCut(a, (point[axis] - a.a[axis]) / u[axis], point);
      const other = Math.abs(v[0]) > Math.abs(v[1]) ? 0 : 1;
      if (v[other]) for (const point of [a.a, a.b]) addCut(b, (point[other] - b.a[other]) / v[other], point);
    }
  }
  const edges = new Map<string, [number, number]>();
  const leftIndex = yield* windingIndex(operands[0]!, budget), rightIndex = yield* windingIndex(operands[1]!, budget);
  const occupied = function* (point: Vec2, direction: Vec2): Generator<void, boolean> {
    const a = yield* contains(leftIndex, point, direction, budget, fillRule);
    if (operation === "union" ? a : !a) return a;
    const b = yield* contains(rightIndex, point, direction, budget, fillRule);
    return operation === "difference" ? !b : b;
  };
  for (const segment of segments) {
    segment.cuts.sort((a, b) => a.t - b.t);
    for (let i = 0; i + 1 < segment.cuts.length; i++) {
      if (budget.step()) yield;
      const a = segment.cuts[i]!.point, b = segment.cuts[i + 1]!.point;
      const dx = b[0] - a[0], dy = b[1] - a[1], length = Math.hypot(dx, dy);
      if (length <= epsilon) continue;
      const midpoint: Vec2 = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
      const leftInside = yield* occupied(midpoint, [-dy, dx]);
      const rightInside = yield* occupied(midpoint, [dy, -dx]);
      if (leftInside === rightInside) continue;
      const start = vertex(leftInside ? a : b), end = vertex(leftInside ? b : a);
      if (start !== end) edges.set(`${start},${end}`, [start, end]);
    }
  }
  const outgoing = new Map<number, number[]>();
  for (const [start, end] of edges.values()) { const list = outgoing.get(start) ?? []; list.push(end); outgoing.set(start, list); }
  const contours: Vec2[][] = [];
  while (edges.size) {
    const first = edges.values().next().value!;
    let [start, end] = first;
    const contour: Vec2[] = [];
    for (;;) {
      if (budget.step()) yield;
      contour.push(vertices[start]!); edges.delete(`${start},${end}`);
      if (end === first[0]) break;
      const candidates = (outgoing.get(end) ?? []).filter(next => edges.has(`${end},${next}`));
      if (!candidates.length) return yield* exactBooleanRegion(operation, left, right, fillRule, budget);
      // The immediately clockwise edge from the reversed incoming ray follows
      // the same filled face even at a vertex where two components touch.
      const incoming = subtract(vertices[start]!, vertices[end]!);
      let next = candidates[0]!, best = Infinity;
      for (const candidate of candidates) {
        const ray = subtract(vertices[candidate]!, vertices[end]!);
        const angle = (Math.atan2(incoming[1], incoming[0]) - Math.atan2(ray[1], ray[0]) + 2 * Math.PI) % (2 * Math.PI);
        if (angle < best) { next = candidate; best = angle; }
      }
      start = end; end = next;
    }
    const simplified: Vec2[] = [];
    for (let i = 0; i < contour.length; i++) {
      if (budget.step()) yield;
      // Use the retained neighbours: removing several almost-collinear points
      // against their old neighbours can erase a corner between short edges.
      const a = simplified.at(-1) ?? contour[contour.length - 1]!, b = contour[i]!, c = contour[i + 1] ?? simplified[0] ?? contour[0]!;
      const u = subtract(b, a), v = subtract(c, b);
      if (u[0] * v[0] + u[1] * v[1] >= 0 && Math.abs(cross(u, v)) <= epsilon * Math.hypot(c[0] - a[0], c[1] - a[1])) continue;
      simplified.push(b);
    }
    if (simplified.length >= 3 && Math.abs(regionArea(simplified)) > epsilon * epsilon) contours.push(simplified);
  }
  return { dimension: 2, contours, ...(left.color ? { color: left.color } : {}) };
}

export function* transformRegion(region: Region, matrix: Matrix, budget: GeometryBudget): Generator<void, Region> {
  const contours: Vec2[][] = [];
  const reflected = matrix[0][0] * matrix[1][1] - matrix[1][0] * matrix[0][1] < 0;
  for (const contour of region.contours) {
    budget.allocate(contour.length, 0);
    const points: Vec2[] = [];
    for (const [x, y] of contour) {
      if (budget.step()) yield;
      const point: Vec2 = [matrix[0][0] * x + matrix[1][0] * y + matrix[3][0], matrix[0][1] * x + matrix[1][1] * y + matrix[3][1]];
      if (!point.every(Number.isFinite)) throw new RangeError("non-finite transformed geometry");
      points.push(point);
    }
    // Keep material on the left of both outer boundaries and holes.
    if (reflected) points.reverse();
    if (regionArea(points) !== 0) contours.push(points);
  }
  // Reversing planar winding also normalizes the transformed boundary on the
  // native polygon grid. Preserve raw coordinates for other affine transforms.
  const transformed = { ...region, contours };
  return reflected ? yield* quantizeRegion(transformed, budget) : transformed;
}
