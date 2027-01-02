import { collapsedVertices, constructionTolerance, vertexTolerance, transformRoundoff, cross, dot, meshBounds, normalize, subtract, transformMesh, triangleCross, type Color, type Matrix, type Mesh, type Vec3 } from "./mesh.js";
import type { GeometryBudget } from "./geometry-budget.js";
import { cube } from "./primitives.js";
import { conformMesh, repairWinding, triangulateFace } from "./topology.js";

interface Plane { normal: Vec3; distance: number }
interface Polygon { points: Vec3[]; plane: Plane; color?: Color; cut?: boolean }
interface PlaneGroup { center: Vec3; radius: number; distance: number; planes?: Plane[]; children?: [PlaneGroup, PlaneGroup] }
// bounds encloses a bounded solid; boundaryBounds encloses finite faces in a
// subtree's cell. Points outside the latter may still be inside the solid.
interface BspNode { plane?: Plane; polygons: Polygon[]; front?: BspNode; back?: BspNode; bounds?: { min: Vec3; max: Vec3 }; boundaryBounds?: { min: Vec3; max: Vec3 }; inverted?: boolean; convex?: { origin: Vec3; group: PlaneGroup }; classifier?: Classifier }
type Classifier = { tree: BspNode } | { operation: "union" | "difference" | "intersection"; left: Classifier; right: Classifier; bounds?: { min: Vec3; max: Vec3 } };
interface Partition { front: Polygon[]; back: Polygon[]; coplanarFront: Polygon[]; coplanarBack: Polygon[] }

// Disjoint unions already prove a separating plane. Retain that partition
// only for the exact mesh. Affine transforms copy that proof explicitly;
// topology changes cannot accidentally reuse it.
const separatedUnions = new WeakMap<Mesh, { plane: Plane; clearance: number; front: Mesh; back: Mesh }>();
// Keep the solid's membership rule independently of its clipped boundary.
// Rebuilding a BSP from a curved cavity otherwise compares its many parallel
// nested surfaces quadratically. These immutable trees retain planes only.
const classifiers = new WeakMap<Mesh, Classifier>();
// Derive planes before affine rounding can tilt very thin triangles. Keep
// this provenance lazy: rendering a transformed mesh needs no boundary BSP.
const transformedBoundaries = new WeakMap<Mesh, { source: Mesh; matrix: Matrix }>();

function singularMatrix(matrix: Matrix): boolean {
  const a = normalize(matrix[0]), b = normalize(matrix[1]), c = normalize(matrix[2]);
  const terms = [a[0] * b[1] * c[2], a[1] * b[2] * c[0], a[2] * b[0] * c[1], -a[0] * b[2] * c[1], -a[1] * b[0] * c[2], -a[2] * b[1] * c[0]];
  if (Math.abs(terms.reduce((sum, term) => sum + term, 0)) > Number.EPSILON * 32 * terms.reduce((sum, term) => sum + Math.abs(term), 0)) return false;
  // An exact dyadic determinant distinguishes truly dependent columns from
  // small invertible transforms and cancellation in the floating estimate.
  const view = new DataView(new ArrayBuffer(8));
  const columns = matrix.slice(0, 3).map(column => {
    const values = column.map(value => {
      view.setFloat64(0, value);
      const bits = view.getBigUint64(0), field = Number((bits >> 52n) & 2047n);
      const magnitude = (bits & ((1n << 52n) - 1n)) | (field ? 1n << 52n : 0n);
      return { mantissa: bits >> 63n ? -magnitude : magnitude, exponent: field ? field - 1075 : -1074 };
    });
    const exponent = Math.min(...values.filter(value => value.mantissa !== 0n).map(value => value.exponent));
    return values.map(value => value.mantissa ? value.mantissa << BigInt(value.exponent - exponent) : 0n);
  });
  const [x, y, z] = columns as [bigint[], bigint[], bigint[]];
  return x[0]! * (y[1]! * z[2]! - y[2]! * z[1]!) + x[1]! * (y[2]! * z[0]! - y[0]! * z[2]!) + x[2]! * (y[0]! * z[1]! - y[1]! * z[0]!) === 0n;
}

function polygonPlane(points: Vec3[]): Plane | undefined {
  const origin = points[0];
  if (!origin) return undefined;
  let largest = 0, selected: Vec3 | undefined;
  for (let i = 1; i + 1 < points.length; i++) {
    const normal = triangleCross(origin, points[i]!, points[i + 1]!);
    const area = Math.hypot(...normal);
    if (area > largest) { largest = area; selected = normal; }
  }
  // Boundary refinement can put several collinear points first. Their tiny
  // rounding cross product must not define the plane of the whole face.
  if (!selected) return undefined;
  const normal = normalize(selected);
  return { normal, distance: dot(normal, origin) };
}

function mapPlane(source: Plane, inverse: Vec3[], translation: Vec3): Plane | undefined {
  const normal = [0, 1, 2].map(axis => inverse[0]![axis]! * source.normal[0] + inverse[1]![axis]! * source.normal[1] + inverse[2]![axis]! * source.normal[2]) as Vec3;
  const length = Math.hypot(...normal), distance = (source.distance + dot(normal, translation)) / length;
  if (!Number.isFinite(length) || !length || !Number.isFinite(distance)) return undefined;
  return { normal: normal.map(value => value / length) as Vec3, distance };
}

function partition(polygon: Polygon, plane: Plane, epsilon: number, budget: GeometryBudget): Partition {
  const result: Partition = { front: [], back: [], coplanarFront: [], coplanarBack: [] };
  // A face defines its own oriented plane. Reclassifying very thin triangles
  // numerically can send that face into the same child forever during build.
  if (polygon.plane === plane) { result.coplanarFront.push(polygon); return result; }
  const distances = polygon.points.map(point => dot(plane.normal, point) - plane.distance);
  const sides = distances.map(value => value > epsilon ? 1 : value < -epsilon ? -1 : 0);
  const front = sides.includes(1), back = sides.includes(-1);
  if (!front && !back) {
    (dot(plane.normal, polygon.plane.normal) >= 0 ? result.coplanarFront : result.coplanarBack).push(polygon);
  } else if (!back) result.front.push(polygon);
  else if (!front) result.back.push(polygon);
  else {
    // Adjacent near-plane vertices need their signs retained: treating both
    // as coplanar copies that directed edge into both clipped fragments.
    // Keep isolated near-plane vertices coplanar, avoiding unstable cuts
    // across edges that meet the plane within coordinate roundoff.
    for (let i = 0; i < sides.length; i++) if (sides[i] === 0
      && (Math.abs(distances[(i + 1) % sides.length]!) <= epsilon || Math.abs(distances[(i + sides.length - 1) % sides.length]!) <= epsilon))
      sides[i] = distances[i]! > 0 ? 1 : distances[i]! < 0 ? -1 : 0;
    const frontPoints: Vec3[] = [], backPoints: Vec3[] = [];
    for (let i = 0; i < polygon.points.length; i++) {
      const next = (i + 1) % polygon.points.length;
      const point = polygon.points[i]!, endpoint = polygon.points[next]!;
      if (sides[i]! >= 0) frontPoints.push(point);
      if (sides[i]! <= 0) backPoints.push(point);
      if (sides[i]! * sides[next]! < 0) {
        const ratio = distances[i]! / (distances[i]! - distances[next]!);
        const intersection: Vec3 = [point[0] + ratio * (endpoint[0] - point[0]), point[1] + ratio * (endpoint[1] - point[1]), point[2] + ratio * (endpoint[2] - point[2])];
        // The ratio becomes ill-conditioned when an edge barely crosses a
        // plane. Estimate the dot-product roundoff before dividing by that
        // small distance change; a fixed spatial weld radius cannot cover it.
        const error = (p: Vec3): number => Number.EPSILON * 8 * (Math.abs(plane.distance) + p.reduce((sum, value, axis) => sum + Math.abs(value * plane.normal[axis]!), 0))
          + (transformRoundoff.get(p) ?? 0);
        // Interpolate earlier seam allowances without conditioning them again:
        // repeated cuts otherwise turn a repair radius into unbounded error.
        const precision = Math.hypot(...subtract(endpoint, point)) * (error(point) + error(endpoint)) / Math.abs(distances[i]! - distances[next]!)
          + (1 - ratio) * (vertexTolerance.get(point) ?? 0) + ratio * (vertexTolerance.get(endpoint) ?? 0);
        if (precision > epsilon) vertexTolerance.set(intersection, precision);
        const roundoff = (1 - ratio) * (transformRoundoff.get(point) ?? 0) + ratio * (transformRoundoff.get(endpoint) ?? 0);
        if (roundoff) transformRoundoff.set(intersection, roundoff);
        budget.allocate(1, 0); frontPoints.push(intersection); backPoints.push(intersection);
      }
    }
    // A cut can leave three almost collinear points. Keeping their original
    // plane would let a collapsed fragment classify an entire half-space.
    const hasArea = (points: Vec3[]): boolean => {
      for (let i = 1; i + 1 < points.length; i++) {
        budget.step();
        const a = subtract(points[i]!, points[0]!), b = subtract(points[i + 1]!, points[0]!);
        if (Math.hypot(...cross(a, b)) > epsilon * (Math.hypot(...a) + Math.hypot(...b))) return true;
      }
      return false;
    };
    if (hasArea(frontPoints)) { budget.allocate(0, 1); result.front.push({ ...polygon, points: frontPoints }); }
    if (hasArea(backPoints)) { budget.allocate(0, 1); result.back.push({ ...polygon, points: backPoints }); }
  }
  return result;
}

function* groupPlanes(planes: Plane[], origin: Vec3, budget: GeometryBudget): Generator<void, PlaneGroup> {
  const min: Vec3 = [Infinity, Infinity, Infinity], max: Vec3 = [-Infinity, -Infinity, -Infinity];
  let distance = Infinity;
  for (const plane of planes) {
    if (budget.step()) yield;
    for (const axis of [0, 1, 2] as const) { min[axis] = Math.min(min[axis], plane.normal[axis]); max[axis] = Math.max(max[axis], plane.normal[axis]); }
    distance = Math.min(distance, plane.distance - dot(plane.normal, origin));
  }
  const center: Vec3 = [(min[0] + max[0]) / 2, (min[1] + max[1]) / 2, (min[2] + max[2]) / 2];
  let radius = 0;
  for (const plane of planes) { if (budget.step()) yield; radius = Math.max(radius, Math.hypot(...subtract(plane.normal, center))); }
  const group: PlaneGroup = { center, radius, distance };
  // Keep rejecting planes individually ordered: an unrelated leaf plane can
  // split a polygon before a later plane rejects the whole fragment.
  if (planes.length <= 1) { group.planes = planes; return group; }
  let axis: 0 | 1 | 2 = 0;
  for (const candidate of [1, 2] as const) if (max[candidate] - min[candidate] > max[axis] - min[axis]) axis = candidate;
  let lower: Plane[] = [], upper: Plane[] = [];
  for (const plane of planes) { if (budget.step()) yield; (plane.normal[axis] < center[axis] ? lower : upper).push(plane); }
  if (!lower.length || !upper.length) { const middle = planes.length >>> 1; lower = planes.slice(0, middle); upper = planes.slice(middle); }
  group.children = [yield* groupPlanes(lower, origin, budget), yield* groupPlanes(upper, origin, budget)];
  return group;
}

function* clipConvex(polygons: Polygon[], convex: NonNullable<BspNode["convex"]>, inverted: boolean, epsilon: number, budget: GeometryBudget, rejected?: Polygon[]): Generator<void, Polygon[]> {
  const result: Polygon[] = [];
  for (const polygon of polygons) {
    let remaining: Polygon | undefined = polygon;
    const center: Vec3 = [0, 0, 0];
    for (const point of polygon.points) {
      if (budget.step()) yield;
      for (const axis of [0, 1, 2] as const) center[axis] += (point[axis] - convex.origin[axis]) / polygon.points.length;
    }
    const pending = [convex.group];
    while (pending.length && remaining) {
      const group = pending.pop()!;
      let inside = true;
      for (const point of remaining.points) {
        if (budget.step()) yield;
        const relative = subtract(point, convex.origin);
        // Every normal lies in this ball. Cauchy-Schwarz bounds all its
        // half-spaces together; strict admission leaves coplanar faces to the
        // ordinary orientation-sensitive partition rule.
        if (dot(group.center, relative) + group.radius * Math.hypot(...relative) - group.distance >= -epsilon) { inside = false; break; }
      }
      if (inside) continue;
      if (group.children) {
        const [a, b] = group.children;
        // Visit the likely rejecting direction first, before unrelated planes
        // can subdivide a polygon that is wholly outside the solid.
        const first = dot(a.center, center) - a.distance >= dot(b.center, center) - b.distance;
        pending.push(first ? b : a, first ? a : b); continue;
      }
      for (const plane of group.planes!) {
        if (!remaining) break;
        if (budget.step(remaining.points.length)) yield;
        const parts = partition(remaining, plane, epsilon, budget);
        (inverted ? rejected : result)?.push(...parts.front, ...parts.coplanarFront);
        remaining = parts.back[0] ?? parts.coplanarBack[0];
      }
    }
    if (remaining) (inverted ? result : rejected)?.push(remaining);
  }
  return result;
}

function* build(tree: BspNode, polygons: Polygon[], epsilon: number, budget: GeometryBudget): Generator<void> {
  const pending = [{ tree, polygons }];
  const bounds = new WeakMap<Polygon, { min: Vec3; max: Vec3 }>();
  while (pending.length) {
    const task = pending.pop()!;
    if (!task.polygons.length) continue;
    let extent = task.tree.boundaryBounds;
    if (extent || !task.tree.plane && task.polygons.length > 32) {
      // Retained classifiers share the previous bounds; expand a fresh copy.
      extent = task.tree.boundaryBounds = extent ? { min: [...extent.min], max: [...extent.max] }
        : { min: [Infinity, Infinity, Infinity], max: [-Infinity, -Infinity, -Infinity] };
      for (const polygon of task.polygons) {
        if (budget.step()) yield;
        let box = bounds.get(polygon);
        if (!box) {
          box = { min: [Infinity, Infinity, Infinity], max: [-Infinity, -Infinity, -Infinity] };
          for (const point of polygon.points) {
            if (budget.step()) yield;
            for (const axis of [0, 1, 2] as const) { box.min[axis] = Math.min(box.min[axis], point[axis]); box.max[axis] = Math.max(box.max[axis], point[axis]); }
          }
          bounds.set(polygon, box);
        }
        for (const axis of [0, 1, 2] as const) { extent.min[axis] = Math.min(extent.min[axis], box.min[axis]); extent.max[axis] = Math.max(extent.max[axis], box.max[axis]); }
      }
    }
    if (!task.tree.plane) {
      task.tree.plane = task.polygons[0]!.plane;
      // Sampling keeps plane selection linear overall while avoiding long
      // chains through ordered revolved and extruded surfaces.
      if (task.polygons.length > 32) {
        let best = Infinity;
        const sampleCount = Math.min(32, Math.ceil(Math.sqrt(task.polygons.length)));
        const minimum = extent!.min, maximum = extent!.max;
        const candidates = Array.from({ length: 8 }, (_, candidate) => task.polygons[Math.floor(candidate * task.polygons.length / 8)]!.plane);
        for (const axis of [0, 1, 2] as const) {
          const normal: Vec3 = [0, 0, 0]; normal[axis] = 1;
          candidates.push({ normal, distance: (minimum[axis] + maximum[axis]) / 2 });
        }
        const tested = new Set<string>();
        for (let candidate = 0; candidate < candidates.length; candidate++) {
          const plane = candidates[candidate]!;
          if (budget.step()) yield;
          const key = `${plane.normal.join(",")},${plane.distance}`;
          if (tested.has(key)) continue;
          tested.add(key);
          let front = 0, back = 0, spanning = 0;
          for (let sample = 0; sample < sampleCount; sample++) {
            const polygon = task.polygons[Math.floor(sample * task.polygons.length / sampleCount)]!;
            if (budget.step(polygon.points.length)) yield;
            let positive = false, negative = false;
            for (const point of polygon.points) {
              const distance = dot(plane.normal, point) - plane.distance;
              positive ||= distance > epsilon; negative ||= distance < -epsilon;
            }
            if (positive) front++;
            if (negative) back++;
            if (positive && negative) spanning++;
          }
          let score = Math.abs(front - back) + spanning * 3;
          if (score >= best) continue;
          if (candidate >= 8) {
            // A spatial separator has no boundary of its own. Both children
            // must contain boundary faces, and no face may lie on the cut.
            // Crossing faces can be split: both children still reach oriented
            // boundary planes that distinguish solid and empty leaves.
            let positive = 0, negative = 0, invalid = false;
            const axis = candidate - 8;
            for (const polygon of task.polygons) {
              if (budget.step()) yield;
              // These candidates are coordinate planes. The cached extrema
              // give the same classification without rescanning every point.
              const extent = bounds.get(polygon)!;
              const p = extent.max[axis]! - plane.distance > epsilon;
              const n = extent.min[axis]! - plane.distance < -epsilon;
              if (!p && !n) { invalid = true; break; }
              if (p) positive++; if (n) negative++;
            }
            if (invalid || !positive || !negative || Math.max(positive, negative) >= task.polygons.length * 0.9) continue;
            // Bound new faces so repeated balanced cuts cannot fragment
            // whole surfaces at every level of the tree.
            if (positive + negative - task.polygons.length > 2 * Math.sqrt(task.polygons.length)) continue;
            // The complete scan knows the real fragment count. Do not accept
            // a cut whose sample underestimated its splitting cost.
            score = (Math.abs(positive - negative) + (positive + negative - task.polygons.length) * 3) * sampleCount / task.polygons.length;
            if (score >= best) continue;
          }
          best = score; task.tree.plane = plane;
        }
      }
    }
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

function* classify(polygons: Polygon[], classifier: Classifier, inside: boolean, epsilon: number, budget: GeometryBudget, rejected?: Polygon[]): Generator<void, Polygon[]> {
  const result: Polygon[] = [];
  const pending = [{ polygons, classifier, inside, output: result, rejected }];
  while (pending.length) {
    if (budget.step()) yield;
    const task = pending.pop()!;
    if (!task.polygons.length) continue;
    if ("tree" in task.classifier) {
      for (const polygon of yield* clip(task.polygons, task.classifier.tree, epsilon, budget, task.inside, task.rejected)) task.output.push(polygon);
      continue;
    }
    if (task.classifier.bounds) {
      const bounds = task.classifier.bounds, candidates: Polygon[] = [];
      for (const polygon of task.polygons) {
        if (budget.step(polygon.points.length)) yield;
        const separated = ([0, 1, 2] as const).some(axis => polygon.points.every(point => point[axis] < bounds.min[axis] - epsilon)
          || polygon.points.every(point => point[axis] > bounds.max[axis] + epsilon));
        if (!separated) candidates.push(polygon);
        else (task.inside ? task.rejected : task.output)?.push(polygon);
      }
      task.polygons = candidates;
      if (!candidates.length) continue;
    }
    const { operation, left, right } = task.classifier;
    const conjunction = operation === "union" ? !task.inside : task.inside;
    const rightInside = operation === "difference" ? !task.inside : task.inside;
    const intermediate: Polygon[] = [];
    // Route both sides of each partition once. AND continues with accepted
    // fragments; OR continues with rejected fragments. Reclassifying the left
    // operand for its complement would multiply work through nested solids.
    pending.push({ polygons: intermediate, classifier: right, inside: rightInside, output: task.output, rejected: task.rejected });
    pending.push({ polygons: task.polygons, classifier: left, inside: task.inside,
      output: conjunction ? intermediate : task.output, rejected: conjunction ? task.rejected : intermediate });
  }
  return result;
}

function* clip(polygons: Polygon[], tree: BspNode, epsilon: number, budget: GeometryBudget, complement = false, rejected?: Polygon[]): Generator<void, Polygon[]> {
  const result: Polygon[] = [];
  const pending = [{ polygons, tree }];
  const polygonBounds = new WeakMap<Polygon, { min: Vec3; max: Vec3 }>();
  while (pending.length) {
    const task = pending.pop()!;
    if (!task.polygons.length) continue;
    if (task.tree.bounds) {
      const bounds = task.tree.bounds, candidates: Polygon[] = [];
      // Bounds prove separation more tightly than clipping planes. Preserve
      // small positive gaps while allowing coordinate rounding at their edges.
      const precision = Math.max(...bounds.min.map(value => Math.abs(value) * Number.EPSILON * 16), ...bounds.max.map(value => Math.abs(value) * Number.EPSILON * 16));
      for (const polygon of task.polygons) {
        if (budget.step(polygon.points.length)) yield;
        const separated = ([0, 1, 2] as const).some(axis => polygon.points.every(point => point[axis] < bounds.min[axis] - precision)
          || polygon.points.every(point => point[axis] > bounds.max[axis] + precision));
        if (!separated) candidates.push(polygon);
        else (!!tree.inverted === complement ? result : rejected)?.push(polygon);
      }
      task.polygons = candidates;
      if (!candidates.length) continue;
    }
    if (task.tree.classifier) {
      for (const polygon of yield* classify(task.polygons, task.tree.classifier, !!tree.inverted !== complement, epsilon, budget, rejected)) result.push(polygon);
      continue;
    }
    if (task.tree.convex) {
      for (const polygon of yield* clipConvex(task.polygons, task.tree.convex, !!tree.inverted !== complement, epsilon, budget, rejected)) result.push(polygon);
      continue;
    }
    if (!task.tree.plane) { for (const polygon of task.polygons) (complement ? rejected : result)?.push(polygon); continue; }
    const front: Polygon[] = [], back: Polygon[] = [];
    for (const polygon of task.polygons) {
      if (budget.step(polygon.points.length)) yield;
      const bounds = task.tree.boundaryBounds;
      let separated = false;
      const first = polygon.points[0]!;
      if (bounds && (first[0] < bounds.min[0] - epsilon || first[0] > bounds.max[0] + epsilon
        || first[1] < bounds.min[1] - epsilon || first[1] > bounds.max[1] + epsilon
        || first[2] < bounds.min[2] - epsilon || first[2] > bounds.max[2] + epsilon)) {
        let extent = polygonBounds.get(polygon);
        if (!extent) {
          if (budget.step(polygon.points.length)) yield;
          extent = { min: [Infinity, Infinity, Infinity], max: [-Infinity, -Infinity, -Infinity] };
          for (const point of polygon.points) for (const axis of [0, 1, 2] as const) {
            extent.min[axis] = Math.min(extent.min[axis], point[axis]); extent.max[axis] = Math.max(extent.max[axis], point[axis]);
          }
          polygonBounds.set(polygon, extent);
        }
        separated = extent.max[0] < bounds.min[0] - epsilon || extent.min[0] > bounds.max[0] + epsilon
          || extent.max[1] < bounds.min[1] - epsilon || extent.min[1] > bounds.max[1] + epsilon
          || extent.max[2] < bounds.min[2] - epsilon || extent.min[2] > bounds.max[2] + epsilon;
      }
      if (separated) {
        // The polygon is already inside this BSP cell. When it cannot meet
        // any of the cell's finite boundary faces, one point determines its
        // membership; extended clipping planes need not fragment it.
        const center: Vec3 = [0, 0, 0];
        if (budget.step(polygon.points.length)) yield;
        for (const point of polygon.points) for (const axis of [0, 1, 2] as const) center[axis] += point[axis] / polygon.points.length;
        let node = task.tree, outside: boolean | undefined;
        while (node.plane && !node.classifier && !node.convex) {
          if (budget.step()) yield;
          const distance = dot(node.plane.normal, center) - node.plane.distance;
          // A point on an extended plane does not determine the polygon's
          // side unless the whole face is coplanar with that plane.
          if (Math.abs(distance) <= epsilon) {
            if (budget.step(polygon.points.length)) yield;
            if (polygon.points.some(point => Math.abs(dot(node.plane!.normal, point) - node.plane!.distance) > epsilon)) break;
          }
          const positive = distance > epsilon || distance >= -epsilon && dot(polygon.plane.normal, node.plane.normal) >= 0;
          const child = positive ? node.front : node.back;
          if (!child) { outside = positive; break; }
          node = child;
        }
        if (outside !== undefined) {
          (outside !== complement ? result : rejected)?.push(polygon);
          continue;
        }
      }
      const parts = partition(polygon, task.tree.plane, epsilon, budget);
      for (const part of parts.front) front.push(part);
      for (const part of parts.coplanarFront) front.push(part);
      for (const part of parts.back) back.push(part);
      for (const part of parts.coplanarBack) back.push(part);
    }
    if (task.tree.front) pending.push({ tree: task.tree.front, polygons: front });
    else for (const polygon of front) (complement ? rejected : result)?.push(polygon);
    if (task.tree.back) pending.push({ tree: task.tree.back, polygons: back });
    else for (const polygon of back) (complement ? result : rejected)?.push(polygon);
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
  tree.inverted = !tree.inverted;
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

export function* orientSolid(mesh: Mesh, budget: GeometryBudget): Generator<void, Mesh | undefined> {
  // Constructed solids retain their proven orientation and classification.
  if (mesh.convex || classifiers.has(mesh) || separatedUnions.has(mesh)) return mesh;
  let repaired = mesh.closed ? mesh : yield* repairWinding(mesh, budget);
  // Split T-junctions before deciding that the geometric surface is open.
  if (!repaired) repaired = yield* repairWinding(yield* conformMesh(mesh, budget), budget);
  if (!repaired) return undefined;
  mesh = repaired;
  const origin = mesh.vertices[0];
  let volume = 0;
  for (const face of mesh.faces) {
    if (budget.step(face.vertices.length)) yield;
    if (origin && face.vertices.length >= 3) {
      const first = subtract(mesh.vertices[face.vertices[0]!]!, origin);
      for (let i = 1; i + 1 < face.vertices.length; i++) volume += dot(first, cross(subtract(mesh.vertices[face.vertices[i]!]!, origin), subtract(mesh.vertices[face.vertices[i + 1]!]!, origin)));
    }
  }
  // Raw polyhedra retain their supplied winding. Solid operations interpret
  // a globally reversed closed boundary as the same bounded volume.
  if (volume >= 0) return mesh;
  const result: Mesh = { ...mesh, faces: [] };
  budget.allocate(0, mesh.faces.length);
  for (const face of mesh.faces) {
    if (budget.step(face.vertices.length)) yield;
    result.faces.push({ ...face, vertices: [...face.vertices].reverse() });
  }
  return result;
}

function* polygons(mesh: Mesh, budget: GeometryBudget): Generator<void, Polygon[]> {
  const result: Polygon[] = [];
  const boundary = transformedBoundaries.get(mesh);
  let inverse: Vec3[] | undefined;
  if (boundary) {
    if (budget.step(36)) yield;
    const matrix = boundary.matrix, determinant = dot(matrix[0], cross(matrix[1], matrix[2]));
    if (Number.isFinite(determinant) && determinant !== 0) {
      inverse = [cross(matrix[1], matrix[2]), cross(matrix[2], matrix[0]), cross(matrix[0], matrix[1])];
      for (const column of inverse) for (const axis of [0, 1, 2] as const) column[axis] /= determinant;
    }
  }
  for (const [index, face] of mesh.faces.entries()) {
    if (budget.step(face.vertices.length)) yield;
    const points = face.vertices.map(index => mesh.vertices[index]!);
    let plane: Plane | undefined;
    if (boundary && inverse) {
      const original = boundary.source.faces[index]!;
      if (budget.step(original.vertices.length)) yield;
      const source = polygonPlane(original.vertices.map(vertex => boundary.source.vertices[vertex]!));
      if (source) plane = mapPlane(source, inverse, boundary.matrix[3]);
    }
    plane ??= polygonPlane(points);
    if (plane) result.push({ points, plane, ...(face.color ? { color: face.color } : {}), ...(face.cut ? { cut: true } : {}) });
  }
  return result;
}

function* meshTree(mesh: Mesh, epsilon: number, budget: GeometryBudget): Generator<void, BspNode> {
  const classifier = classifiers.get(mesh);
  if (classifier) return { polygons: yield* polygons(mesh, budget), classifier };
  const separated = separatedUnions.get(mesh);
  if (separated && separated.clearance > epsilon) {
    if (budget.step()) yield;
    const front = yield* meshTree(separated.front, epsilon, budget), back = yield* meshTree(separated.back, epsilon, budget);
    front.bounds = meshBounds(separated.front); back.bounds = meshBounds(separated.back);
    return { polygons: [], plane: separated.plane, front, back };
  }
  if (separated) {
    // A later operation can have a tolerance larger than the original gap.
    // Retain both solid membership rules instead of rebuilding a boundary BSP
    // that would treat the nearly coincident faces as one partition.
    const front = yield* meshTree(separated.front, epsilon, budget);
    const back = yield* meshTree(separated.back, epsilon, budget);
    front.bounds = meshBounds(separated.front); back.bounds = meshBounds(separated.back);
    return { polygons: yield* polygons(mesh, budget), classifier: {
      operation: "union", left: yield* retainClassifier(front, budget), right: yield* retainClassifier(back, budget)
    } };
  }
  const root: BspNode = { polygons: [] };
  const faces = yield* polygons(mesh, budget);
  if (!mesh.convex) { yield* build(root, faces, epsilon, budget); return root; }
  if (faces.length > 16) {
    const bounds = meshBounds(mesh), origin: Vec3 = [0, 0, 0];
    for (const axis of [0, 1, 2] as const) origin[axis] = bounds.min[axis] + (bounds.max[axis] - bounds.min[axis]) / 2;
    // Coplanar hull triangles share a half-space. Retain every boundary face
    // below, but classify against each exactly equal plane only once.
    const planes = new Map<string, Plane>();
    for (const face of faces) {
      if (budget.step()) yield;
      planes.set(`${face.plane.normal.join(",")},${face.plane.distance}`, face.plane);
    }
    root.convex = { origin, group: yield* groupPlanes([...planes.values()], origin, budget) };
  }
  // A convex solid is the intersection of the back half-spaces of its faces.
  // Its BSP has no front branches, so no polygon partitioning is necessary.
  let node = root;
  for (let i = 0; i < faces.length; i++) {
    if (budget.step()) yield;
    node.plane = faces[i]!.plane; node.polygons.push(faces[i]!);
    if (i + 1 < faces.length) { node.back = { polygons: [] }; node = node.back; }
  }
  return root;
}

export interface SurfaceOrderNode { normal: Vec3; distance: number; start: number; count: number; front?: number; back?: number }

/** Split intersecting surfaces once; viewers can traverse either side first. */
export function* surfaceOrder(mesh: Mesh, budget: GeometryBudget): Generator<void, { mesh: Mesh; nodes: SurfaceOrderNode[] }> {
  const triangles: Polygon[] = [];
  for (const face of mesh.faces) for (const triangle of yield* triangulateFace(mesh, face, budget)) {
    if (budget.step()) yield;
    const points = triangle.vertices.map(i => mesh.vertices[i]!), plane = polygonPlane(points);
    if (plane) triangles.push({ points, plane, ...(face.color ? { color: face.color } : {}), ...(face.cut ? { cut: true } : {}) });
  }
  const root: BspNode = { polygons: [] };
  const bounds = meshBounds(mesh), scale = Math.max(...subtract(bounds.max, bounds.min));
  const epsilon = Math.max(constructionTolerance.get(mesh.vertices) ?? 0, scale * 1e-12,
    ...[...bounds.min, ...bounds.max].map(value => Math.abs(value) * Number.EPSILON * 16));
  yield* build(root, triangles, epsilon, budget);
  const result: Mesh = { dimension: 3, vertices: [], faces: [] }, ordered: BspNode[] = [], indices = new Map<BspNode, number>();
  for (const node of nodes(root)) {
    if (budget.step()) yield;
    if (node.plane) { indices.set(node, ordered.length); ordered.push(node); }
  }
  const order: SurfaceOrderNode[] = [];
  for (const node of ordered) {
    const start = result.vertices.length;
    for (const polygon of node.polygons) for (let i = 1; i + 1 < polygon.points.length; i++) {
      if (budget.step()) yield;
      budget.allocate(3, 1);
      const index = result.vertices.length;
      result.vertices.push(polygon.points[0]!, polygon.points[i]!, polygon.points[i + 1]!);
      result.faces.push({ vertices: [index, index + 1, index + 2], ...(polygon.color ? { color: polygon.color } : {}), ...(polygon.cut ? { cut: true } : {}) });
    }
    order.push({ ...node.plane!, start, count: result.vertices.length - start,
      ...(node.front ? { front: indices.get(node.front)! } : {}), ...(node.back ? { back: indices.get(node.back)! } : {}) });
  }
  return { mesh: result, nodes: order };
}

function* retainClassifier(tree: BspNode, budget: GeometryBudget): Generator<void, Classifier> {
  if (tree.classifier) return tree.classifier;
  const root: BspNode = { polygons: [] }, pending = [{ source: tree, target: root }];
  while (pending.length) {
    if (budget.step()) yield;
    const { source, target } = pending.pop()!;
    if (source.bounds) target.bounds = source.bounds;
    if (source.boundaryBounds) target.boundaryBounds = source.boundaryBounds;
    if (source.classifier) { target.classifier = source.classifier; continue; }
    if (source.convex) { target.convex = source.convex; continue; }
    if (source.plane) target.plane = source.plane;
    for (const side of ["front", "back"] as const) if (source[side]) {
      target[side] = { polygons: [] };
      pending.push({ source: source[side], target: target[side] });
    }
  }
  return { tree: root };
}

/** Face colors leave solid membership and component partitions unchanged. */
export function* colorSolid(mesh: Mesh, color: Color, budget: GeometryBudget): Generator<void, Mesh> {
  const result: Mesh = { ...mesh, faces: [] };
  budget.allocate(0, mesh.faces.length);
  for (const face of mesh.faces) {
    if (budget.step()) yield;
    result.faces.push({ ...face, color: face.color ?? color });
  }
  const classifier = classifiers.get(mesh);
  if (classifier) classifiers.set(result, classifier);
  const boundary = transformedBoundaries.get(mesh);
  if (boundary) transformedBoundaries.set(result, boundary);
  const separated = separatedUnions.get(mesh);
  if (separated) separatedUnions.set(result, { ...separated,
    front: yield* colorSolid(separated.front, color, budget), back: yield* colorSolid(separated.back, color, budget) });
  return result;
}

/** Affine transforms preserve solid membership when their inverse exists. */
export function* transformSolid(mesh: Mesh, matrix: Matrix, budget: GeometryBudget): Generator<void, Mesh> {
  const result = yield* transformMesh(mesh, matrix, budget);
  if (budget.step(36)) yield;
  if (collapsedVertices.has(mesh.vertices) || singularMatrix(matrix)) {
    collapsedVertices.add(result.vertices);
    return result;
  }
  const determinant = dot(matrix[0], cross(matrix[1], matrix[2]));
  if (!Number.isFinite(determinant) || determinant === 0) return result;
  const boundary = transformedBoundaries.get(mesh);
  let combined = matrix;
  if (boundary) {
    if (budget.step(48)) yield;
    combined = boundary.matrix.map((column, i) => [0, 1, 2].map(axis =>
      matrix[0][axis]! * column[0] + matrix[1][axis]! * column[1] + matrix[2][axis]! * column[2] + (i === 3 ? matrix[3][axis]! : 0)) as Vec3) as Matrix;
  }
  transformedBoundaries.set(result, { source: boundary?.source ?? mesh, matrix: combined });
  if (!classifiers.has(mesh) && !separatedUnions.has(mesh)) return result;
  const inverse = [cross(matrix[1], matrix[2]), cross(matrix[2], matrix[0]), cross(matrix[0], matrix[1])];
  for (const column of inverse) for (const axis of [0, 1, 2] as const) column[axis] /= determinant;
  const point = (p: Vec3): Vec3 => [0, 1, 2].map(axis => matrix[0][axis]! * p[0] + matrix[1][axis]! * p[1] + matrix[2][axis]! * p[2] + matrix[3][axis]!) as Vec3;
  function* bounds(source: { min: Vec3; max: Vec3 }): Generator<void, { min: Vec3; max: Vec3 } | undefined> {
    const min: Vec3 = [Infinity, Infinity, Infinity], max: Vec3 = [-Infinity, -Infinity, -Infinity];
    for (let corner = 0; corner < 8; corner++) {
      if (budget.step()) yield;
      const p = point([0, 1, 2].map(axis => (corner & (1 << axis) ? source.max : source.min)[axis]!) as Vec3);
      if (!p.every(Number.isFinite)) return undefined;
      for (const axis of [0, 1, 2] as const) { min[axis] = Math.min(min[axis], p[axis]); max[axis] = Math.max(max[axis], p[axis]); }
    }
    return { min, max };
  }
  const classifier = classifiers.get(mesh);
  if (!classifier) {
    const separated = separatedUnions.get(mesh)!, separator = mapPlane(separated.plane, inverse, matrix[3]);
    if (!separator) return result;
    // Preserve the known partition without constructing either child's BSP.
    // A final transform needs only the boundary, not a new solid classifier.
    const normal = separated.plane.normal;
    const direction = [0, 1, 2].map(axis => matrix[0][axis]! * normal[0] + matrix[1][axis]! * normal[1] + matrix[2][axis]! * normal[2]) as Vec3;
    separatedUnions.set(result, { plane: separator, clearance: separated.clearance * Math.abs(dot(separator.normal, direction)),
      front: yield* transformSolid(separated.front, matrix, budget), back: yield* transformSolid(separated.back, matrix, budget) });
    return result;
  }
  const copies = new Map<Classifier, Classifier>(), pending: Classifier[] = [];
  const copy = (source: Classifier): Classifier => {
    let target = copies.get(source);
    if (!target) {
      target = "tree" in source ? { tree: { polygons: [] } } : { ...source };
      copies.set(source, target); pending.push(source);
    }
    return target;
  };
  const transformed = copy(classifier);
  while (pending.length) {
    if (budget.step()) yield;
    const source = pending.pop()!, target = copies.get(source)!;
    if (!("tree" in source) && !("tree" in target)) {
      if (source.bounds) {
        const transformed = yield* bounds(source.bounds);
        if (!transformed) return result;
        target.bounds = transformed;
      }
      target.left = copy(source.left); target.right = copy(source.right); continue;
    }
    if (!("tree" in source) || !("tree" in target)) throw new Error("inconsistent solid classifier");
    const nodes = [{ source: source.tree, target: target.tree }];
    while (nodes.length) {
      if (budget.step()) yield;
      const { source, target } = nodes.pop()!;
      if (source.bounds) {
        const transformed = yield* bounds(source.bounds);
        if (!transformed) return result;
        target.bounds = transformed;
      }
      if (source.classifier) { target.classifier = copy(source.classifier); continue; }
      if (source.convex) {
        const origin = point(source.convex.origin), groups = [source.convex.group], planes: Plane[] = [];
        if (!origin.every(Number.isFinite)) return result;
        while (groups.length) {
          if (budget.step()) yield;
          const group = groups.pop()!;
          if (group.children) groups.push(...group.children);
          if (group.planes) for (const original of group.planes) {
            if (budget.step()) yield;
            const transformed = mapPlane(original, inverse, matrix[3]);
            if (!transformed) return result;
            planes.push(transformed);
          }
        }
        target.convex = { origin, group: yield* groupPlanes(planes, origin, budget) }; continue;
      }
      if (source.plane) {
        const transformed = mapPlane(source.plane, inverse, matrix[3]);
        if (!transformed) return result;
        target.plane = transformed;
      }
      for (const side of ["front", "back"] as const) if (source[side]) {
        target[side] = { polygons: [] }; nodes.push({ source: source[side], target: target[side] });
      }
    }
  }
  classifiers.set(result, transformed);
  return result;
}

export function* booleanMesh(operation: "union" | "difference" | "intersection", left: Mesh, right: Mesh, budget: GeometryBudget, onInvalid?: (mesh: Mesh) => void): Generator<void, Mesh> {
  if (collapsedVertices.has(left.vertices)) left = { dimension: 3, vertices: [], faces: [] };
  if (collapsedVertices.has(right.vertices)) right = { dimension: 3, vertices: [], faces: [] };
  if (!left.faces.length) return operation === "union" ? right : left;
  if (!right.faces.length) return operation === "intersection" ? right : left;
  const aSolid = yield* orientSolid(left, budget), bSolid = yield* orientSolid(right, budget);
  if (!aSolid) onInvalid?.(left);
  if (!bSolid) onInvalid?.(right);
  left = aSolid ?? { dimension: 3, vertices: [], faces: [] };
  right = bSolid ?? { dimension: 3, vertices: [], faces: [] };
  if (!left.faces.length) return operation === "union" ? right : left;
  if (!right.faces.length) return operation === "intersection" ? right : left;
  const aBounds = meshBounds(left), bBounds = meshBounds(right);
  const min: Vec3 = [0, 0, 0], max: Vec3 = [0, 0, 0];
  let separatingAxis: 0 | 1 | 2 | undefined;
  for (const axis of [0, 1, 2] as const) {
    min[axis] = Math.min(aBounds.min[axis], bBounds.min[axis]); max[axis] = Math.max(aBounds.max[axis], bBounds.max[axis]);
    if (aBounds.max[axis] < bBounds.min[axis] || bBounds.max[axis] < aBounds.min[axis]) separatingAxis = axis;
  }
  if (separatingAxis !== undefined && operation !== "union") return operation === "difference" ? left : { dimension: 3, vertices: [], faces: [] };
  if (separatingAxis !== undefined) {
    const normal: Vec3 = [0, 0, 0]; normal[separatingAxis] = 1;
    const leftFirst = aBounds.max[separatingAxis] < bBounds.min[separatingAxis];
    const lower = leftFirst ? aBounds : bBounds, upper = leftFirst ? bBounds : aBounds;
    const distance = lower.max[separatingAxis] + (upper.min[separatingAxis] - lower.max[separatingAxis]) / 2;
    return yield* separatedMesh(left, right, { normal, distance }, Math.min(distance - lower.max[separatingAxis], upper.min[separatingAxis] - distance), !leftFirst, budget);
  }
  // An oversized cutter must not erase the smaller operand's features. Use
  // the smaller solid's extent, retaining the coordinate precision floor.
  const scale = Math.min(Math.max(...subtract(aBounds.max, aBounds.min)), Math.max(...subtract(bBounds.max, bBounds.min)));
  const construction = Math.max(constructionTolerance.get(left.vertices) ?? 0, constructionTolerance.get(right.vertices) ?? 0);
  // A coarse spatial tolerance can discard part of nearly coplanar faces.
  // Construction error and the later distance calculation's rounding add.
  const epsilon = construction + Math.max(scale * Number.EPSILON * 16, ...min.map(value => Math.abs(value) * Number.EPSILON * 16), ...max.map(value => Math.abs(value) * Number.EPSILON * 16));
  let a: BspNode | undefined, b: BspNode | undefined;
  for (const entry of [
    { container: left, inner: right, outerBounds: aBounds, innerBounds: bBounds },
    { container: right, inner: left, outerBounds: bBounds, innerBounds: aBounds }
  ]) {
    if (!entry.container.convex || operation === "difference" && entry.container === left) continue;
    if (![0, 1, 2].every(axis => entry.innerBounds.min[axis]! > entry.outerBounds.min[axis]! + epsilon
      && entry.innerBounds.max[axis]! < entry.outerBounds.max[axis]! - epsilon)) continue;
    const tree = entry.container === left ? a ??= yield* meshTree(left, epsilon, budget) : b ??= yield* meshTree(right, epsilon, budget);
    let inside = true, planes = 0;
    for (const node of nodes(tree)) {
      for (const { plane } of node.polygons) {
        if (budget.step()) yield;
        planes++;
        // A convex solid contains the entire box only if its farthest corner
        // lies strictly behind every supporting plane. Include arithmetic
        // error; contact and uncertain comparisons retain ordinary clipping.
        let distance = -plane.distance, magnitude = Math.abs(plane.distance);
        for (const axis of [0, 1, 2] as const) {
          const coordinate = plane.normal[axis] >= 0 ? entry.innerBounds.max[axis] : entry.innerBounds.min[axis];
          const term = plane.normal[axis] * coordinate;
          distance += term; magnitude += Math.abs(term);
        }
        if (!(distance < -epsilon - Number.EPSILON * 16 * magnitude)) { inside = false; break; }
      }
      if (!inside) break;
    }
    if (inside && planes) return operation === "union" ? entry.container : operation === "intersection" ? entry.inner : { dimension: 3, vertices: [], faces: [] };
  }
  let separated = separatedUnions.get(left);
  const other = separatedUnions.get(right);
  // Route an incoming connected solid through the existing partition. Rejoining
  // the children from rounded bounds can erase the original positive gap.
  if (!separated && operation === "union" && other)
    return yield* booleanMesh("union", right, left, budget, onInvalid);
  let parts = separated ? yield* partitionSeparated(right, separated.plane, budget) : undefined;
  let narrowLeft = !!separated && separated.clearance <= epsilon;
  let narrowRight = !!other && other.clearance <= epsilon;
  if (!parts) {
    // A distant component can put a wide gap above a narrow one in the
    // partition tree. Repartition both operands along that inner gap when
    // it separates whole components, without creating any boundary faces.
    const pending = [{ mesh: left, left: true }];
    if (operation === "union") pending.unshift({ mesh: right, left: false });
    while (pending.length) {
      if (budget.step()) yield;
      const entry = pending.pop()!, candidate = separatedUnions.get(entry.mesh);
      if (!candidate) continue;
      pending.push({ mesh: candidate.front, left: entry.left }, { mesh: candidate.back, left: entry.left });
      if (candidate.clearance > epsilon) continue;
      if (entry.left) narrowLeft = true; else narrowRight = true;
      if (candidate === separated) continue;
      const rightParts = yield* partitionSeparated(right, candidate.plane, budget);
      if (!rightParts) continue;
      const leftParts = yield* partitionSeparated(left, candidate.plane, budget);
      if (!leftParts?.front || !leftParts.back) continue;
      separated = { plane: candidate.plane, clearance: leftParts.clearance, front: leftParts.front, back: leftParts.back };
      parts = rightParts;
      break;
    }
  }
  if (separated) {
    // Partition only along already proven gaps; no new boundary faces are
    // introduced. Each side can then be clipped at its own coordinate scale.
    // Difference and intersection cannot extend either component across its
    // separating plane. Distribute cuts across gaps below the clipping tolerance
    // so the nearby faces never enter the same boundary classifier.
    parts ??= operation === "union" || !narrowLeft ? undefined : { front: right, back: right, clearance: separated.clearance };
    if (!parts && operation === "union") {
      // Process the separated cutter components in turn. A narrow gap then
      // stays with the component it belongs to during each boundary clip.
      if (other && narrowLeft) return yield* booleanMesh("union",
        yield* booleanMesh("union", left, other.back, budget, onInvalid), other.front, budget, onInvalid);
      if (other && narrowRight) return yield* booleanMesh("union", right, left, budget, onInvalid);
    }
    if (parts) {
      const front = parts.front ? yield* booleanMesh(operation, separated.front, parts.front, budget, onInvalid)
        : operation === "intersection" ? undefined : separated.front;
      const back = parts.back ? yield* booleanMesh(operation, separated.back, parts.back, budget, onInvalid)
        : operation === "intersection" ? undefined : separated.back;
      if (!front?.faces.length) return back ?? { dimension: 3, vertices: [], faces: [] };
      if (!back?.faces.length) return front;
      return yield* separatedMesh(front, back, separated.plane, Math.min(separated.clearance, parts.clearance), true, budget);
    }
  }
  a ??= yield* meshTree(left, epsilon, budget); b ??= yield* meshTree(right, epsilon, budget);
  // Clipping changes stored boundary faces, but retains the classification
  // planes. These original bounds remain valid through clipping and inversion.
  a.bounds = aBounds; b.bounds = bBounds;
  const classifier: Classifier = { operation, left: yield* retainClassifier(a, budget), right: yield* retainClassifier(b, budget) };
  // A small clipping volume rejects polygons before the larger operand can
  // subdivide them along boundary planes that do not survive the intersection.
  if (operation === "intersection" && subtract(bBounds.max, bBounds.min).reduce((v, n) => v * n, 1) < subtract(aBounds.max, aBounds.min).reduce((v, n) => v * n, 1)) {
    [classifier.left, classifier.right] = [classifier.right, classifier.left];
  }
  if (operation !== "union") invert(a);
  if (operation === "intersection") {
    yield* clipTree(b, a, epsilon, budget); invert(b);
    yield* clipTree(a, b, epsilon, budget); yield* clipTree(b, a, epsilon, budget);
  } else {
    yield* clipTree(a, b, epsilon, budget); yield* clipTree(b, a, epsilon, budget);
    invert(b); yield* clipTree(b, a, epsilon, budget); invert(b);
  }
  // Clipping has already selected the boundary. Rebuilding a combined BSP
  // only subdivides those surviving faces; no further classification uses it.
  if (operation !== "union") { invert(a); invert(b); }
  const result: Mesh = { dimension: 3, vertices: [], faces: [] };
  if (construction) constructionTolerance.set(result.vertices, construction);
  // An intersection of convex solids remains convex. Keep that proof for
  // later Boolean operations instead of rebuilding a general boundary BSP.
  if (operation === "intersection" && left.convex && right.convex) result.convex = true;
  const vertices = new Map<string, number>();
  for (const tree of [a, b]) for (const node of nodes(tree)) for (const polygon of node.polygons) {
    if (budget.step(polygon.points.length)) yield;
    const indices: number[] = [];
    for (const point of polygon.points) {
      const key = point.map((value, axis) => Math.round((value - min[axis]!) / epsilon)).join(",");
      let index = vertices.get(key);
      if (index === undefined) { budget.allocate(1, 0); index = result.vertices.length; vertices.set(key, index); result.vertices.push(point); }
      if (indices.at(-1) !== index) indices.push(index);
    }
    if (indices[0] === indices.at(-1)) indices.pop();
    if (indices.length >= 3) {
      budget.allocate(0, 1);
      // Keep cut provenance separate from explicit color so an enclosing color()
      // can still override the exporter's default cut-surface material.
      result.faces.push({ vertices: indices, ...(polygon.color ? { color: polygon.color } : {}),
        ...(polygon.cut || operation === "difference" && tree === b ? { cut: true } : {}) });
    }
  }
  if (result.faces.length) result.closed = true;
  if (!result.convex) {
    classifier.bounds = meshBounds(result);
    classifiers.set(result, classifier);
  }
  return result;
}

function* partitionSeparated(mesh: Mesh, plane: Plane, budget: GeometryBudget): Generator<void, { front: Mesh | undefined; back: Mesh | undefined; clearance: number } | undefined> {
  let front = true, back = true, clearance = Infinity;
  for (const point of mesh.vertices) {
    if (budget.step()) yield;
    const distance = dot(plane.normal, point) - plane.distance;
    front &&= distance >= 0;
    back &&= distance <= 0;
    clearance = Math.min(clearance, Math.abs(distance));
    if (!front && !back) break;
  }
  if (front || back) return { front: front ? mesh : undefined, back: front ? undefined : mesh, clearance };
  const separated = separatedUnions.get(mesh);
  if (!separated) return undefined;
  const a = yield* partitionSeparated(separated.front, plane, budget);
  if (!a) return undefined;
  const b = yield* partitionSeparated(separated.back, plane, budget);
  if (!b) return undefined;
  const parts = { front: a.front, back: a.back, clearance: Math.min(a.clearance, b.clearance) };
  for (const side of ["front", "back"] as const) {
    const first = a[side], second = b[side];
    parts[side] = first && second ? yield* separatedMesh(first, second, separated.plane, separated.clearance, true, budget) : first ?? second;
  }
  return parts;
}

function* separatedMesh(first: Mesh, second: Mesh, plane: Plane, clearance: number, firstIsFront: boolean, budget: GeometryBudget): Generator<void, Mesh> {
  budget.allocate(first.vertices.length + second.vertices.length, first.faces.length + second.faces.length);
  const result: Mesh = { dimension: 3, vertices: [...first.vertices, ...second.vertices], faces: [...first.faces], closed: true };
  const construction = Math.max(constructionTolerance.get(first.vertices) ?? 0, constructionTolerance.get(second.vertices) ?? 0);
  if (construction) constructionTolerance.set(result.vertices, construction);
  for (const face of second.faces) {
    if (budget.step(face.vertices.length)) yield;
    result.faces.push({ ...face, vertices: face.vertices.map(i => i + first.vertices.length) });
  }
  separatedUnions.set(result, { plane, clearance, front: firstIsFront ? first : second, back: firstIsFront ? second : first });
  return result;
}

/** The solid leaves of its boundary BSP partition a polyhedron into convex
 * cells. Minkowski sums distribute over this union, including concave inputs. */
export function* convexCells(mesh: Mesh, budget: GeometryBudget): Generator<void, Vec3[][]> {
  if (!mesh.faces.length) return [];
  if (mesh.convex) return [mesh.vertices];
  if (separatedUnions.has(mesh)) {
    // A proven gap lets each component keep its own convex partition.
    const pending: Mesh[] = [mesh], result: Vec3[][] = [];
    while (pending.length) {
      if (budget.step()) yield;
      const part = pending.pop()!, split = separatedUnions.get(part);
      if (split) pending.push(split.front, split.back);
      else for (const cell of yield* convexCells(part, budget)) result.push(cell);
    }
    return result;
  }
  const classifier = classifiers.get(mesh);
  if (classifier) {
    // Minkowski distributes over overlapping unions too. Reuse the retained
    // members instead of cutting their combined boundary into slivers.
    // Other Boolean expressions still need the boundary partition below.
    const pending = [classifier], members: BspNode[] = [];
    let supported = true;
    while (pending.length) {
      if (budget.step()) yield;
      const member = pending.pop()!;
      if (!("tree" in member)) {
        if (member.operation !== "union") { supported = false; break; }
        pending.push(member.left, member.right);
      } else if (member.tree.classifier) pending.push(member.tree.classifier);
      else if (member.tree.bounds) {
        if (!member.tree.convex) for (const node of nodes(member.tree)) {
          if (budget.step()) yield;
          if (node.classifier || node.convex) { supported = false; break; }
        }
        if (!supported) break;
        members.push(member.tree);
      } else { supported = false; break; }
    }
    if (supported) {
      const result: Vec3[][] = [];
      for (const member of members) {
        if (!member.convex) {
          for (const cell of yield* partitionCells(member, member.bounds!, budget)) result.push(cell);
          continue;
        }
        const groups = [member.convex.group];
        let tree: BspNode | undefined;
        while (groups.length) {
          if (budget.step()) yield;
          const group = groups.pop()!;
          if (group.children) groups.push(...group.children);
          if (group.planes) for (const plane of group.planes) {
            if (budget.step()) yield;
            tree = { polygons: [], plane, ...(tree ? { back: tree } : {}) };
          }
        }
        if (tree) for (const cell of yield* partitionCells(tree, member.bounds!, budget)) result.push(cell);
      }
      return result;
    }
  }
  const solid = yield* orientSolid(mesh, budget);
  if (!solid) return [];
  mesh = solid;
  const bounds = meshBounds(mesh), span = subtract(bounds.max, bounds.min);
  const epsilon = Math.max(...span.map(n => n * 1e-9), ...bounds.min.map(n => Math.abs(n) * Number.EPSILON * 16), ...bounds.max.map(n => Math.abs(n) * Number.EPSILON * 16));
  const boundary = yield* polygons(mesh, budget);
  let convex = true;
  for (const polygon of boundary) {
    for (const point of mesh.vertices) {
      if (budget.step()) yield;
      if (dot(polygon.plane.normal, point) - polygon.plane.distance > epsilon) { convex = false; break; }
    }
    if (!convex) break;
  }
  if (convex) return [mesh.vertices];
  const tree: BspNode = { polygons: [] };
  yield* build(tree, boundary, epsilon, budget);
  return yield* partitionCells(tree, bounds, budget);
}

function* partitionCells(tree: BspNode, bounds: { min: Vec3; max: Vec3 }, budget: GeometryBudget): Generator<void, Vec3[][]> {
  const span = subtract(bounds.max, bounds.min);
  const epsilon = Math.max(...span.map(n => n * 1e-9), ...bounds.min.map(n => Math.abs(n) * Number.EPSILON * 16), ...bounds.max.map(n => Math.abs(n) * Number.EPSILON * 16));
  const box = cube(span, false, budget);
  for (const point of box.vertices) for (const axis of [0, 1, 2] as const) point[axis] += bounds.min[axis];
  const pending: { tree: BspNode; cell: Polygon[] }[] = [{ tree, cell: yield* polygons(box, budget) }], result: Vec3[][] = [];
  const points = (cell: Polygon[]): Vec3[] => {
    const unique = new Map<string, Vec3>();
    for (const polygon of cell) for (const point of polygon.points) unique.set(point.map((n, axis) => Math.round((n - bounds.min[axis]!) / epsilon)).join(","), point);
    return [...unique.values()];
  };
  while (pending.length) {
    const { tree, cell } = pending.pop()!;
    if (!tree.plane) continue;
    const plane = tree.plane, vertices = points(cell);
    let front = false, back = false;
    for (const point of vertices) {
      if (budget.step()) yield;
      const distance = dot(plane.normal, point) - plane.distance;
      if (distance > epsilon) front = true;
      if (distance < -epsilon) back = true;
    }
    let frontCell: Polygon[] = [], backCell: Polygon[] = [];
    if (!front) backCell = cell;
    else if (!back) frontCell = cell;
    else {
      const capPoints = new Map<string, Vec3>();
      for (const polygon of cell) {
        if (budget.step(polygon.points.length)) yield;
        const split = partition(polygon, plane, epsilon, budget);
        for (const p of split.front) frontCell.push(p);
        for (const p of split.back) backCell.push(p);
        for (const p of [...split.front, ...split.back]) for (const point of p.points) if (Math.abs(dot(plane.normal, point) - plane.distance) <= epsilon)
          capPoints.set(point.map((n, axis) => Math.round((n - bounds.min[axis]!) / epsilon)).join(","), point);
      }
      const cap = [...capPoints.values()], center: Vec3 = [0, 0, 0];
      for (const point of cap) for (const axis of [0, 1, 2] as const) center[axis] += point[axis] / cap.length;
      const u = normalize(cross(Math.abs(plane.normal[2]) < 0.9 ? [0, 0, 1] : [0, 1, 0], plane.normal)), v = cross(plane.normal, u);
      cap.sort((a, b) => Math.atan2(dot(subtract(a, center), v), dot(subtract(a, center), u)) - Math.atan2(dot(subtract(b, center), v), dot(subtract(b, center), u)));
      if (cap.length >= 3) {
        budget.allocate(0, 2);
        backCell.push({ points: cap, plane });
        frontCell.push({ points: [...cap].reverse(), plane: { normal: [-plane.normal[0], -plane.normal[1], -plane.normal[2]], distance: -plane.distance } });
      }
    }
    if (frontCell.length && tree.front) pending.push({ tree: tree.front, cell: frontCell });
    if (backCell.length) {
      if (tree.back) pending.push({ tree: tree.back, cell: backCell });
      else { const vertices = points(backCell); budget.allocate(vertices.length, 0); result.push(vertices); }
    }
  }
  return result;
}
