import type { GeometryBudget } from "./geometry-budget.js";
import type { Region, Vec2 } from "./mesh.js";

type Point = { x: bigint; y: bigint; d: bigint };
type Segment = { a: Point; b: Point; cuts: { n: bigint; d: bigint; point: Point }[] };
type WindingIndex = { min: bigint; max: bigint; right: bigint; edges?: Segment[]; children?: [WindingIndex, WindingIndex] };

function gcd(a: bigint, b: bigint): bigint {
  a = a < 0n ? -a : a; b = b < 0n ? -b : b;
  while (b) { const next = a % b; a = b; b = next; }
  return a;
}

function point(x: bigint, y: bigint, d = 1n): Point {
  if (d < 0n) { x = -x; y = -y; d = -d; }
  const divisor = gcd(gcd(x, y), d);
  return { x: x / divisor, y: y / divisor, d: d / divisor };
}

const cross = (a: [bigint, bigint], b: [bigint, bigint]): bigint => a[0] * b[1] - a[1] * b[0];
const vector = (a: Point, b: Point): [bigint, bigint] => [b.x * a.d - a.x * b.d, b.y * a.d - a.y * b.d];

/** Exact fallback for arrangements whose floating-point boundary cannot close.
 * Intersections retain rational coordinates until each contour is complete. */
export function* exactBooleanRegion(operation: "union" | "difference" | "intersection", left: Region, right: Region, fillRule: "evenodd" | "nonzero", budget: GeometryBudget): Generator<void, Region> {
  const view = new DataView(new ArrayBuffer(8));
  const binary = (value: number): [bigint, number] => {
    view.setFloat64(0, value);
    const bits = view.getBigUint64(0), field = Number((bits >> 52n) & 2047n);
    const mantissa = (bits & ((1n << 52n) - 1n)) | (field ? 1n << 52n : 0n);
    return [bits >> 63n ? -mantissa : mantissa, field ? field - 1075 : -1074];
  };
  const encoded: { x: [bigint, number]; y: [bigint, number] }[] = [];
  let exponent = Infinity;
  for (const region of [left, right]) for (const contour of region.contours) for (const [x, y] of contour) {
    if (budget.step(8)) yield;
    budget.allocate(1, 0);
    const entry = { x: binary(x), y: binary(y) };
    if (entry.x[0]) exponent = Math.min(exponent, entry.x[1]);
    if (entry.y[0]) exponent = Math.min(exponent, entry.y[1]);
    encoded.push(entry);
  }
  if (!Number.isFinite(exponent)) return { dimension: 2, contours: [] };
  const operands: Segment[][] = [[], []], segments: Segment[] = [];
  let position = 0;
  for (const [side, region] of [left, right].entries()) {
    for (const contour of region.contours) {
      const points: Point[] = [];
      for (let i = 0; i < contour.length; i++) {
        if (budget.step(8)) yield;
        budget.allocate(1, 0);
        const { x, y } = encoded[position++]!;
        points.push(point(x[0] ? x[0] << BigInt(x[1] - exponent) : 0n, y[0] ? y[0] << BigInt(y[1] - exponent) : 0n));
      }
      for (let i = 0; i < points.length; i++) {
        const a = points[i]!, b = points[(i + 1) % points.length]!;
        if (a.x === b.x && a.y === b.y) continue;
        budget.allocate(2, 0);
        const segment = { a, b, cuts: [{ n: 0n, d: 1n, point: a }, { n: 1n, d: 1n, point: b }] };
        segments.push(segment); operands[side]!.push(segment);
      }
    }
  }
  const cut = (segment: Segment, n: bigint, d: bigint, point: Point): void => {
    if (d < 0n) { n = -n; d = -d; }
    if (n > 0n && n < d) { budget.allocate(1, 0); segment.cuts.push({ n, d, point }); }
  };
  budget.allocate(segments.length, 0);
  const ordered = segments.map((segment, index) => ({ segment, index, min: segment.a.x < segment.b.x ? segment.a.x : segment.b.x, max: segment.a.x > segment.b.x ? segment.a.x : segment.b.x, low: segment.a.y < segment.b.y ? segment.a.y : segment.b.y, high: segment.a.y > segment.b.y ? segment.a.y : segment.b.y }));
  if (budget.step(16 * ordered.length * Math.ceil(Math.log2(ordered.length + 1)))) yield;
  ordered.sort((a, b) => a.min < b.min ? -1 : a.min > b.min ? 1 : 0);
  for (let i = 0; i < ordered.length; i++) for (let j = i + 1; j < ordered.length; j++) {
    if (budget.step(8)) yield;
    const first = ordered[i]!, second = ordered[j]!;
    if (second.min > first.max) break;
    if (second.low > first.high || first.low > second.high) continue;
    // The exponent range of finite IEEE doubles bounds integer operand sizes.
    if (budget.step(128)) yield;
    const a = first.index < second.index ? first.segment : second.segment, b = first.index < second.index ? second.segment : first.segment, u = vector(a.a, a.b), v = vector(b.a, b.b), w = vector(a.a, b.a);
    const denominator = cross(u, v), t = cross(w, v), s = cross(w, u);
    if (denominator) {
      if (denominator > 0n ? t < 0n || t > denominator || s < 0n || s > denominator : t > 0n || t < denominator || s > 0n || s < denominator) continue;
      budget.allocate(1, 0);
      const intersection = point(a.a.x * denominator + u[0] * t, a.a.y * denominator + u[1] * t, denominator);
      cut(a, t, denominator, intersection); cut(b, s, denominator, intersection);
    } else if (cross(w, u) === 0n) {
      const axisA = u[0] ? "x" : "y", axisB = v[0] ? "x" : "y";
      for (const p of [b.a, b.b]) cut(a, p[axisA] - a.a[axisA], axisA === "x" ? u[0] : u[1], p);
      for (const p of [a.a, a.b]) cut(b, p[axisB] - b.a[axisB], axisB === "x" ? v[0] : v[1], p);
    }
  }
  function* windingIndex(edges: Segment[]): Generator<void, WindingIndex | undefined> {
    if (!edges.length) return undefined;
    if (budget.step(16 * edges.length * Math.ceil(Math.log2(edges.length + 1)))) yield;
    edges.sort((a, b) => { const delta = a.a.y + a.b.y - b.a.y - b.b.y; return delta < 0n ? -1 : delta > 0n ? 1 : 0; });
    function* build(start: number, end: number): Generator<void, WindingIndex> {
      budget.allocate(1, 0);
      let min = edges[start]!.a.y, max = min, right = edges[start]!.a.x;
      for (let i = start; i < end; i++) {
        if (budget.step(8)) yield;
        for (const y of [edges[i]!.a.y, edges[i]!.b.y]) { if (y < min) min = y; if (y > max) max = y; }
        for (const x of [edges[i]!.a.x, edges[i]!.b.x]) if (x > right) right = x;
      }
      if (end - start <= 8) return { min, max, right, edges: edges.slice(start, end) };
      const middle = (start + end) >>> 1;
      return { min, max, right, children: [yield* build(start, middle), yield* build(middle, end)] };
    }
    return yield* build(0, edges.length);
  }
  const leftIndex = yield* windingIndex(operands[0]!), rightIndex = yield* windingIndex(operands[1]!);
  function* inside(index: WindingIndex | undefined, p: Point, direction: [bigint, bigint]): Generator<void, boolean> {
    if (!index) return false;
    let winding = 0;
    const pending = [index];
    while (pending.length) {
      if (budget.step(8)) yield;
      const group = pending.pop()!;
      // A rightward winding ray cannot meet edges strictly to its left.
      // Keep equality so the infinitesimal still resolves coincident edges.
      if (group.min * p.d > p.y || group.max * p.d < p.y || group.right * p.d < p.x) continue;
      if (group.children) { pending.push(...group.children); continue; }
      for (const { a, b } of group.edges!) {
        if (budget.step(64)) yield;
        const above = (y: bigint): boolean => y * p.d === p.y ? direction[1] < 0n : y * p.d > p.y;
        if (above(a.y) === above(b.y)) continue;
        const u = vector(a, b), orientation = cross(u, [p.x - a.x * p.d, p.y - a.y * p.d]);
        const side = orientation || cross(u, direction);
        if (u[1] > 0n ? side > 0n : side < 0n) winding += u[1] > 0n ? 1 : -1;
      }
    }
    return fillRule === "nonzero" ? winding !== 0 : winding % 2 !== 0;
  }
  const occupied = function* (p: Point, direction: [bigint, bigint]): Generator<void, boolean> {
    const a = yield* inside(leftIndex, p, direction);
    if (operation === "union" ? a : !a) return a;
    const b = yield* inside(rightIndex, p, direction);
    return operation === "difference" ? !b : b;
  };
  const vertices: Point[] = [], ids = new Map<string, number>(), edges = new Map<string, [number, number]>();
  const vertex = (p: Point): number => {
    const key = `${p.x},${p.y},${p.d}`;
    let id = ids.get(key);
    if (id === undefined) { budget.allocate(1, 0); id = vertices.length; ids.set(key, id); vertices.push(p); }
    return id;
  };
  for (const segment of segments) {
    if (budget.step(16 * segment.cuts.length * Math.ceil(Math.log2(segment.cuts.length + 1)))) yield;
    segment.cuts.sort((a, b) => { const comparison = a.n * b.d - b.n * a.d; return comparison < 0n ? -1 : comparison > 0n ? 1 : 0; });
    for (let i = 0; i + 1 < segment.cuts.length; i++) {
      if (budget.step(128)) yield;
      const a = segment.cuts[i]!, b = segment.cuts[i + 1]!;
      if (a.n * b.d === b.n * a.d) continue;
      const p = point(a.point.x * b.point.d + b.point.x * a.point.d, a.point.y * b.point.d + b.point.y * a.point.d, 2n * a.point.d * b.point.d);
      const [dx, dy] = vector(a.point, b.point);
      const leftInside = yield* occupied(p, [-dy, dx]), rightInside = yield* occupied(p, [dy, -dx]);
      if (leftInside === rightInside) continue;
      const start = vertex(leftInside ? a.point : b.point), end = vertex(leftInside ? b.point : a.point);
      edges.set(`${start},${end}`, [start, end]);
    }
  }
  const number = (n: bigint, d: bigint): number => {
    const negative = n < 0n; n = negative ? -n : n;
    if (!n) return 0;
    const nShift = Math.max(0, n.toString(2).length - 53), dShift = Math.max(0, d.toString(2).length - 53);
    const power = nShift - dShift + exponent, scale = Math.max(-1022, Math.min(1023, power));
    return (negative ? -1 : 1) * Number(n >> BigInt(nShift)) / Number(d >> BigInt(dShift)) * 2 ** (power - scale) * 2 ** scale;
  };
  const adjacent = new Map<number, number[]>();
  for (const [start, end] of edges.values()) { const list = adjacent.get(start) ?? []; list.push(end); adjacent.set(start, list); }
  const contours: Vec2[][] = [];
  while (edges.size) {
    const [first, second] = edges.values().next().value!;
    let start = first, end = second;
    const boundary: Point[] = [];
    for (;;) {
      if (budget.step(64)) yield;
      budget.allocate(1, 0); boundary.push(vertices[start]!);
      edges.delete(`${start},${end}`);
      if (end === first) break;
      const candidates = (adjacent.get(end) ?? []).filter(next => edges.has(`${end},${next}`));
      if (!candidates.length) throw new Error("Exact polygon boundary is not closed");
      const incoming = vector(vertices[end]!, vertices[start]!);
      let next = candidates[0]!, best: [bigint, bigint] | undefined;
      for (const candidate of candidates) {
        if (budget.step(64)) yield;
        const ray = vector(vertices[end]!, vertices[candidate]!);
        const angle: [bigint, bigint] = [incoming[0] * ray[0] + incoming[1] * ray[1], -cross(incoming, ray)];
        const half = (v: [bigint, bigint]): number => v[1] < 0n || v[1] === 0n && v[0] < 0n ? 1 : 0;
        if (!best || half(angle) < half(best) || half(angle) === half(best) && cross(angle, best) > 0n) { best = angle; next = candidate; }
      }
      start = end; end = next;
    }
    const simplified: Point[] = [];
    for (let i = 0; i < boundary.length; i++) {
      if (budget.step(64)) yield;
      const a = simplified.at(-1) ?? boundary.at(-1)!, b = boundary[i]!, c = boundary[i + 1] ?? simplified[0] ?? boundary[0]!;
      const u = vector(a, b), v = vector(b, c);
      // Remove subdivisions while their coordinates are still exact. Rounding
      // redundant intersections first can turn a straight edge into a zigzag.
      if (cross(u, v) === 0n && u[0] * v[0] + u[1] * v[1] >= 0n) continue;
      simplified.push(b);
    }
    if (simplified.length >= 3) {
      const contour: Vec2[] = [];
      for (const p of simplified) {
        if (budget.step(8)) yield;
        budget.allocate(1, 0); contour.push([number(p.x, p.d), number(p.y, p.d)]);
      }
      contours.push(contour);
    }
  }
  return { dimension: 2, contours, ...(left.color ? { color: left.color } : {}) };
}
