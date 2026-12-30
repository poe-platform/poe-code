import type { GeometryBudget } from "./geometry-budget.js";
import type { Matrix, Region, Vec2 } from "./mesh.js";

interface Segment { a: Vec2; b: Vec2; cuts: number[] }
const cross = (a: Vec2, b: Vec2): number => a[0] * b[1] - a[1] * b[0];
const subtract = (a: Vec2, b: Vec2): Vec2 => [a[0] - b[0], a[1] - b[1]];
const pointAt = (segment: Segment, t: number): Vec2 => [segment.a[0] + (segment.b[0] - segment.a[0]) * t, segment.a[1] + (segment.b[1] - segment.a[1]) * t];

export function regionArea(contour: readonly Vec2[]): number {
  let area = 0;
  const origin = contour[0];
  if (!origin) return 0;
  for (let i = 1; i + 1 < contour.length; i++) area += cross(subtract(contour[i]!, origin), subtract(contour[i + 1]!, origin)) / 2;
  return area;
}

function* contains(region: Region, point: Vec2, budget: GeometryBudget): Generator<void, boolean> {
  let inside = false;
  for (const contour of region.contours) for (let i = 0; i < contour.length; i++) {
    if (budget.step()) yield;
    const a = contour[i]!, b = contour[(i + 1) % contour.length]!;
    if ((a[1] > point[1]) !== (b[1] > point[1]) && point[0] < a[0] + (point[1] - a[1]) * (b[0] - a[0]) / (b[1] - a[1])) inside = !inside;
  }
  return inside;
}

/** Split the planar arrangement, retaining edges separating filled and empty space.
 * Input paths use the even-odd fill rule; output paths have material on the left. */
export function* booleanRegion(operation: "union" | "difference" | "intersection", left: Region, right: Region, budget: GeometryBudget): Generator<void, Region> {
  const segments: Segment[] = [];
  const min: Vec2 = [Infinity, Infinity], max: Vec2 = [-Infinity, -Infinity];
  for (const region of [left, right]) for (const contour of region.contours) for (let i = 0; i < contour.length; i++) {
    if (budget.step()) yield;
    const a = contour[i]!, b = contour[(i + 1) % contour.length]!;
    if (!a.every(Number.isFinite)) throw new TypeError("polygon points must be finite");
    for (const axis of [0, 1] as const) { min[axis] = Math.min(min[axis], a[axis]); max[axis] = Math.max(max[axis], a[axis]); }
    if (a[0] !== b[0] || a[1] !== b[1]) { budget.allocate(2, 0); segments.push({ a, b, cuts: [0, 1] }); }
  }
  if (!segments.length) return { dimension: 2, contours: [] };
  const epsilon = Math.max((max[0] - min[0]) * 1e-10, (max[1] - min[1]) * 1e-10, ...min.map(n => Math.abs(n) * Number.EPSILON * 16), ...max.map(n => Math.abs(n) * Number.EPSILON * 16));
  const addCut = (segment: Segment, t: number): void => {
    if (t > 0 && t < 1) { budget.allocate(1, 0); segment.cuts.push(t); }
  };
  for (let i = 0; i < segments.length; i++) for (let j = i + 1; j < segments.length; j++) {
    if (budget.step()) yield;
    const a = segments[i]!, b = segments[j]!, u = subtract(a.b, a.a), v = subtract(b.b, b.a), w = subtract(b.a, a.a);
    const denominator = cross(u, v);
    if (Math.abs(denominator) > epsilon * Math.max(Math.hypot(...u), Math.hypot(...v))) {
      const t = cross(w, v) / denominator, s = cross(w, u) / denominator;
      if (t >= 0 && t <= 1 && s >= 0 && s <= 1) { addCut(a, t); addCut(b, s); }
    } else if (Math.abs(cross(w, u)) <= epsilon * Math.hypot(...u)) {
      const axis = Math.abs(u[0]) > Math.abs(u[1]) ? 0 : 1;
      if (u[axis]) for (const point of [b.a, b.b]) addCut(a, (point[axis] - a.a[axis]) / u[axis]);
      const other = Math.abs(v[0]) > Math.abs(v[1]) ? 0 : 1;
      if (v[other]) for (const point of [a.a, a.b]) addCut(b, (point[other] - b.a[other]) / v[other]);
    }
  }
  const vertices: Vec2[] = [], vertexIds = new Map<string, number>();
  const vertex = (point: Vec2): number => {
    const key = point.map((value, axis) => Math.round((value - min[axis]!) / epsilon)).join(",");
    let id = vertexIds.get(key);
    if (id === undefined) { budget.allocate(1, 0); id = vertices.length; vertices.push(point); vertexIds.set(key, id); }
    return id;
  };
  const edges = new Map<string, [number, number]>();
  const occupied = function* (point: Vec2): Generator<void, boolean> {
    const a = yield* contains(left, point, budget), b = yield* contains(right, point, budget);
    return operation === "union" ? a || b : operation === "difference" ? a && !b : a && b;
  };
  for (const segment of segments) {
    segment.cuts.sort((a, b) => a - b);
    for (let i = 0; i + 1 < segment.cuts.length; i++) {
      if (budget.step()) yield;
      const a = pointAt(segment, segment.cuts[i]!), b = pointAt(segment, segment.cuts[i + 1]!);
      const dx = b[0] - a[0], dy = b[1] - a[1], length = Math.hypot(dx, dy);
      if (length <= epsilon) continue;
      const midpoint: Vec2 = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2], distance = Math.min(length / 8, epsilon * 4);
      const leftInside = yield* occupied([midpoint[0] - dy / length * distance, midpoint[1] + dx / length * distance]);
      const rightInside = yield* occupied([midpoint[0] + dy / length * distance, midpoint[1] - dx / length * distance]);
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
      if (!candidates.length) throw new Error("Polygon boundary is not closed");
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
    if (contour.length >= 3 && Math.abs(regionArea(contour)) > epsilon * epsilon) contours.push(contour);
  }
  return { dimension: 2, contours, ...(left.color ? { color: left.color } : {}) };
}

export function* transformRegion(region: Region, matrix: Matrix, budget: GeometryBudget): Generator<void, Region> {
  const contours: Vec2[][] = [];
  for (const contour of region.contours) {
    budget.allocate(contour.length, 0);
    const points: Vec2[] = [];
    for (const [x, y] of contour) {
      if (budget.step()) yield;
      const point: Vec2 = [matrix[0][0] * x + matrix[1][0] * y + matrix[3][0], matrix[0][1] * x + matrix[1][1] * y + matrix[3][1]];
      if (!point.every(Number.isFinite)) throw new RangeError("non-finite transformed geometry");
      points.push(point);
    }
    if (regionArea(points) !== 0) contours.push(points);
  }
  return { ...region, contours };
}
