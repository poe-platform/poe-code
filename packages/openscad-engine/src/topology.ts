import { collapsedVertices, constructionTolerance, vertexTolerance, cross, dot, meshBounds, normalize, subtract, type Face, type Mesh, type Vec2, type Vec3 } from "./mesh.js";
import type { GeometryBudget } from "./geometry-budget.js";

/** Repair inconsistent winding only when every edge bounds two faces. Raw
 * polyhedra keep their supplied winding until used as solid operands.
 * An open boundary cannot be repaired into a solid and returns undefined. */
export function* repairWinding(mesh: Mesh, budget: GeometryBudget): Generator<void, Mesh | undefined> {
  const original = mesh;
  const edges = new Map<string, { face: number; forward: boolean }[]>();
  for (let attempt = 0; ; attempt++) {
    edges.clear();
    let repeated = false;
    for (const [face, polygon] of mesh.faces.entries()) for (let i = 0; i < polygon.vertices.length; i++) {
      if (budget.step()) yield;
      const a = polygon.vertices[i]!, b = polygon.vertices[(i + 1) % polygon.vertices.length]!;
      if (a === b) continue;
      const key = a < b ? `${a},${b}` : `${b},${a}`, incident = edges.get(key) ?? [];
      incident.push({ face, forward: a < b }); edges.set(key, incident);
      if (incident.length > 2) repeated = true;
    }
    if (!repeated || attempt) break;
    // Search for repeated faces only when edge incidence requires it. Keep
    // the input intact unless removing them proves a closed solid boundary.
    const unique = new Map<string, Face>();
    for (const face of mesh.faces) {
      if (budget.step(face.vertices.length)) yield;
      const vertices = face.vertices;
      let start = 0;
      for (let i = 1; i < vertices.length; i++) if (vertices[i]! < vertices[start]!) start = i;
      const direction = vertices[(start + 1) % vertices.length]! < vertices[(start + vertices.length - 1) % vertices.length]! ? 1 : -1;
      const key = vertices.map((_, i) => vertices[(start + direction * i + vertices.length) % vertices.length]).join(",");
      if (!unique.has(key)) unique.set(key, face);
    }
    if (unique.size === mesh.faces.length) break;
    budget.allocate(0, unique.size);
    mesh = { ...mesh, faces: [...unique.values()] };
  }
  let inconsistent = false, nonManifold = false;
  for (const incident of edges.values()) {
    if (budget.step()) yield;
    if (incident.length === 1) return undefined;
    if (incident.length !== 2) nonManifold = true;
    else inconsistent ||= incident[0]!.forward === incident[1]!.forward;
  }
  if (nonManifold) return original;
  if (!inconsistent) return mesh;
  const adjacent: { face: number; reverse: boolean }[][] = Array.from({ length: mesh.faces.length }, () => []);
  for (const incident of edges.values()) {
    if (budget.step()) yield;
    const a = incident[0]!, b = incident[1]!, reverse = a.forward === b.forward;
    adjacent[a.face]!.push({ face: b.face, reverse }); adjacent[b.face]!.push({ face: a.face, reverse });
  }

  const signs = new Int8Array(mesh.faces.length);
  const components: { faces: number[]; min: Vec3; max: Vec3; volume: number }[] = [];
  for (let seed = 0; seed < mesh.faces.length; seed++) {
    if (budget.step()) yield;
    if (signs[seed]) continue;
    const faces = [seed], min: Vec3 = [Infinity, Infinity, Infinity], max: Vec3 = [-Infinity, -Infinity, -Infinity];
    const origin = mesh.vertices[mesh.faces[seed]!.vertices[0]!]!;
    signs[seed] = 1;
    let volume = 0;
    for (let cursor = 0; cursor < faces.length; cursor++) {
      const index = faces[cursor]!, face = mesh.faces[index]!;
      for (const edge of adjacent[index]!) {
        if (budget.step()) yield;
        const sign = signs[index]! * (edge.reverse ? -1 : 1);
        if (signs[edge.face]) { if (signs[edge.face] !== sign) return original; }
        else { signs[edge.face] = sign; faces.push(edge.face); }
      }
      for (const vertex of face.vertices) {
        if (budget.step()) yield;
        const point = mesh.vertices[vertex]!;
        for (const axis of [0, 1, 2] as const) { min[axis] = Math.min(min[axis], point[axis]); max[axis] = Math.max(max[axis], point[axis]); }
      }
      const a = subtract(mesh.vertices[face.vertices[0]!]!, origin);
      for (let i = 1; i + 1 < face.vertices.length; i++) {
        if (budget.step()) yield;
        volume += signs[index]! * dot(a, cross(subtract(mesh.vertices[face.vertices[i]!]!, origin), subtract(mesh.vertices[face.vertices[i + 1]!]!, origin)));
      }
    }
    components.push({ faces, min, max, volume });
  }

  // Repair can reverse an entire connected shell. Determine its material
  // side by nesting: outward for exterior shells, inward for enclosed voids.
  // Solid angles avoid ambiguous ray hits on shared triangle edges.
  const reversals: boolean[] = [];
  for (const component of components) {
    const point = mesh.vertices[mesh.faces[component.faces[0]!]!.vertices[0]!]!;
    let depth = 0;
    for (const outer of components) {
      if (budget.step()) yield;
      if (outer === component || outer.min.some((n, axis) => n > component.min[axis]!) || outer.max.some((n, axis) => n < component.max[axis]!)) continue;
      let angle = 0;
      for (const index of outer.faces) {
        const face = mesh.faces[index]!, a = normalize(subtract(mesh.vertices[face.vertices[0]!]!, point));
        for (let i = 1; i + 1 < face.vertices.length; i++) {
          if (budget.step()) yield;
          const b = normalize(subtract(mesh.vertices[face.vertices[i]!]!, point)), c = normalize(subtract(mesh.vertices[face.vertices[i + 1]!]!, point));
          angle += signs[index]! * 2 * Math.atan2(dot(a, cross(b, c)), 1 + dot(a, b) + dot(b, c) + dot(c, a));
        }
      }
      if (Math.abs(angle) > 2 * Math.PI) depth++;
    }
    reversals.push((component.volume < 0) !== (depth % 2 === 1));
  }
  const result: Mesh = { ...mesh, faces: [...mesh.faces] };
  budget.allocate(0, mesh.faces.length);
  for (const [i, component] of components.entries()) for (const index of component.faces) {
    const face = mesh.faces[index]!;
    if (budget.step(face.vertices.length)) yield;
    if ((signs[index]! < 0) !== reversals[i]) {
      result.faces[index] = { ...face, vertices: [...face.vertices].reverse() };
    }
  }
  return result;
}

/** Merge coincident vertices, including extrusion axes and collapsed tips. */
export function* weldMesh(mesh: Mesh, budget: GeometryBudget): Generator<void, Mesh> {
  if (!mesh.vertices.length) return mesh;
  const bounds = meshBounds(mesh);
  const epsilon = Math.max(constructionTolerance.get(mesh.vertices) ?? 0, ...subtract(bounds.max, bounds.min).map(n => n * 1e-12), ...bounds.min.map(n => Math.abs(n) * Number.EPSILON * 8), ...bounds.max.map(n => Math.abs(n) * Number.EPSILON * 8));
  if (epsilon === 0) return { dimension: 3, vertices: [], faces: [] };
  const result: Mesh = { ...mesh, vertices: [], faces: [] }, indices: number[] = [], keys = new Map<string, number[]>();
  const construction = constructionTolerance.get(mesh.vertices);
  if (construction !== undefined) constructionTolerance.set(result.vertices, construction);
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
    if (new Set(vertices).size >= 3) {
      budget.allocate(0, 1);
      result.faces.push({ ...face, vertices });
    }
  }
  return result;
}

/** Ear clipping preserves the input boundary of a planar face, including
 * collinear boundary vertices shared with adjacent polyhedron faces. */
export function* triangulateFace(mesh: Mesh, face: Face, budget: GeometryBudget): Generator<void, Face[]> {
  const boundaryPrecision = face.precision ?? 0;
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
  if (budget.step(face.vertices.length)) yield;
  if (new Set(face.vertices).size !== face.vertices.length) {
    // Clipped boundaries can touch themselves at an existing vertex. Split
    // those closed walks before testing ears, preserving each directed edge.
    // Every extracted loop has unique vertices, so recursion is one level.
    const positions = new Map<number, number>(), path: number[] = [], loops: number[][] = [];
    for (const index of face.vertices) {
      if (budget.step()) yield;
      const start = positions.get(index);
      if (start === undefined) { positions.set(index, path.length); path.push(index); }
      else {
        budget.allocate(0, 1); loops.push(path.slice(start));
        for (let i = start + 1; i < path.length; i++) { if (budget.step()) yield; positions.delete(path[i]!); }
        path.length = start + 1;
      }
    }
    budget.allocate(0, 1); loops.push(path);
    // Oppositely wound loops can be holes connected by retraced bridges.
    // Keep those together for ear clipping; filling them separately would
    // cover the holes. Ignore area signs below the boundary's precision.
    let hole = false;
    for (const vertices of loops) {
      let area = 0, perimeter = 0;
      for (let i = 0; i < vertices.length; i++) {
        if (budget.step()) yield;
        const a = mesh.vertices[vertices[i]!]!, b = mesh.vertices[vertices[(i + 1) % vertices.length]!]!;
        area += dot(normal, cross(subtract(a, origin), subtract(b, origin)));
        perimeter += Math.hypot(...subtract(b, a));
      }
      hole ||= area < -Math.max(boundaryPrecision, constructionTolerance.get(mesh.vertices) ?? mesh.precision ?? 0) * perimeter;
    }
    if (!hole) {
      const result: Face[] = [];
      for (const vertices of loops) {
        const loop = { ...face, vertices };
        for (const triangle of yield* triangulateFace(mesh, loop, budget)) result.push(triangle);
      }
      return result;
    }
  }
  let projectionNormal = normal, warpedQuad = false;
  if (face.vertices.length === 4) {
    const vertices = face.vertices.map(index => mesh.vertices[index]!);
    const span = Math.max(...vertices.map(point => Math.hypot(...subtract(point, origin))));
    warpedQuad = vertices.some(point => Math.abs(dot(normal, subtract(point, origin))) > span * 1e-12);
    if (warpedQuad) {
      // A warped boundary has no single plane. Project along the strongest
      // triangle through its widest coordinate span, keeping its input order
      // when extrema tie. This avoids cancelling opposite local normals.
      const low = [vertices[0]!, vertices[0]!, vertices[0]!], high = [...low];
      for (const point of vertices) for (const axis of [0, 1, 2] as const) {
        if (budget.step()) yield;
        if (point[axis] < low[axis]![axis]) low[axis] = point;
        if (point[axis] > high[axis]![axis]) high[axis] = point;
      }
      let axis = 0;
      for (const candidate of [1, 2]) if (high[candidate]![candidate]! - low[candidate]![candidate]! > high[axis]![axis]! - low[axis]![axis]!) axis = candidate;
      const baseline = subtract(high[axis]!, low[axis]!);
      let largest = 0;
      for (const point of vertices) {
        if (budget.step()) yield;
        const candidate = cross(baseline, subtract(point, low[axis]!)), size = Math.hypot(...candidate);
        if (size > largest) { largest = size; projectionNormal = normalize(candidate); }
      }
      const axisOfProjection = projectionNormal.map(Math.abs).indexOf(Math.max(...projectionNormal.map(Math.abs)));
      // A locally strong triangle can fold the other corners over one
      // another in projection. Keep the area-normal projection in that case.
      for (let i = 0; i < 4; i++) {
        if (budget.step()) yield;
        const turn = cross(subtract(vertices[(i + 1) % 4]!, vertices[i]!), subtract(vertices[(i + 2) % 4]!, vertices[i]!));
        if (turn[axisOfProjection]! * normal[axisOfProjection]! < 0) { projectionNormal = normal; break; }
      }
    }
  }
  const drop = Math.abs(projectionNormal[0]) >= Math.abs(projectionNormal[1]) && Math.abs(projectionNormal[0]) >= Math.abs(projectionNormal[2]) ? 0 : Math.abs(projectionNormal[1]) >= Math.abs(projectionNormal[2]) ? 1 : 2;
  const axes = drop === 0 ? [1, 2] : drop === 1 ? [2, 0] : [0, 1];
  const points = new Map<number, Vec2>();
  const minimum: Vec2 = [Infinity,Infinity], maximum: Vec2 = [-Infinity,-Infinity];
  for (const index of face.vertices) {
    const p = mesh.vertices[index]!, point: Vec2 = [p[axes[0]!]!, p[axes[1]!]!]; points.set(index, point);
    for (const axis of [0,1] as const) { minimum[axis]=Math.min(minimum[axis],point[axis]); maximum[axis]=Math.max(maximum[axis],point[axis]); }
  }
  // Use the same relative precision as vertex welding. Shared edge points
  // introduced by earlier intersections may differ from their line by a few ulps.
  const tolerance = Math.max(boundaryPrecision, constructionTolerance.get(mesh.vertices) ?? mesh.precision ?? 0,
    Math.max(maximum[0]-minimum[0], maximum[1]-minimum[1]) * 1e-12);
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
  if (face.vertices.length === 4 && !warpedQuad) {
    const [a, b, c, d] = face.vertices as [number, number, number, number];
    const first = Math.min(turn(a, b, c), turn(a, c, d)), second = Math.min(turn(a, b, d), turn(b, c, d));
    // Keep a subdivision point on its boundary edge. A diagonal through
    // three nearly collinear vertices creates a zero-area or folded triangle.
    if (first <= 0 && second > 0 || second <= 0 && first > 0) {
      budget.allocate(0, 2);
      return first > 0
        ? [{ ...face, vertices: [a, b, c] }, { ...face, vertices: [a, c, d] }]
        : [{ ...face, vertices: [a, b, d] }, { ...face, vertices: [b, c, d] }];
    }
  }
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
    if (warpedQuad) {
      const [a, b, c, d] = face.vertices as [number, number, number, number];
      const origin = points.get(d)!;
      const [p, q, r] = [a, b, c].map(index => {
        const point = points.get(index)!;
        return [point[0] - origin[0], point[1] - origin[1]] as Vec2;
      }) as [Vec2, Vec2, Vec2];
      const first = (p[0] ** 2 + p[1] ** 2) * (q[0] * r[1] - q[1] * r[0]);
      const second = (q[0] ** 2 + q[1] ** 2) * (p[0] * r[1] - p[1] * r[0]);
      const third = (r[0] ** 2 + r[1] ** 2) * (p[0] * q[1] - p[1] * q[0]);
      // The incircle test chooses a Delaunay diagonal in the projected face.
      // A fan anchored to the first vertex changes a warped solid's volume
      // when the same boundary is supplied with a different starting vertex.
      const determinant = sign * (first - second + third);
      const error = Number.EPSILON * 32 * (Math.abs(first) + Math.abs(second) + Math.abs(third));
      const compare = (a: number, b: number): number => {
        const p = points.get(a)!, q = points.get(b)!;
        return p[0] - q[0] || p[1] - q[1];
      };
      // Cocircular projections have two valid diagonals. Native tessellation
      // breaks that tie in the face's directed plane, including its winding.
      const alternate = determinant > error || Math.abs(determinant) <= error
        && sign * compare(compare(a, c) < 0 ? a : c, compare(b, d) < 0 ? b : d) < 0;
      budget.allocate(0, 2);
      return alternate
        ? [{ ...face, vertices: [a, b, d] }, { ...face, vertices: [b, c, d] }]
        : [{ ...face, vertices: [a, b, c] }, { ...face, vertices: [a, c, d] }];
    }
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
      const orientation = turn(a, b, c);
      if (orientation === 0) {
        const p = points.get(a)!, q = points.get(b)!, r = points.get(c)!;
        // Consecutive corners may coincide within mesh precision. Preserve
        // their directed edges in a negligible triangle so they cannot block
        // every ear of a concave face. Shared-edge refinement can also retrace
        // a tiny part of a straight edge within its junction precision.
        const retraced = Math.min(Math.hypot(p[0] - q[0], p[1] - q[1]), Math.hypot(r[0] - q[0], r[1] - q[1]));
        if (retraced <= tolerance || retraced <= Math.max(tolerance, Math.max(maximum[0] - minimum[0], maximum[1] - minimum[1]) * 1e-9)
          && (p[0] - q[0]) * (r[0] - q[0]) + (p[1] - q[1]) * (r[1] - q[1]) > 0) {
          budget.allocate(0, 1); result.push({ ...face, vertices: [a, b, c] }); remaining.splice(i, 1); removed = true; break;
        }
      }
      if (orientation <= 0) continue;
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

/** Retain construction accuracy in the returned data, including across workers. */
export function* finalizeMesh(mesh: Mesh, budget: GeometryBudget): Generator<void, Mesh> {
  // Line and point hulls intentionally contain degenerate facets. They have
  // no solid boundary to repair, and welding would erase their raw geometry.
  if (!collapsedVertices.has(mesh.vertices)) mesh = yield* conformMesh(mesh, budget);
  const precision = constructionTolerance.get(mesh.vertices);
  return precision === undefined ? mesh : { ...mesh, precision };
}

/** BSP fragments can meet at a vertex in the middle of a neighboring edge.
 * Split those edges using existing vertex identities before exposing the mesh. */
export function* conformMesh(mesh: Mesh, budget: GeometryBudget): Generator<void, Mesh> {
  const balances = new Map<string, { a: number; b: number; balance: number }>();
  const key = (a: number, b: number): string => `${Math.min(a, b)},${Math.max(a, b)}`;
  const change = (a: number, b: number, amount: number): void => {
    const id = key(a, b), edge = balances.get(id);
    const balance = (edge?.balance ?? 0) + (a < b ? amount : -amount);
    if (!balance) balances.delete(id);
    else if (edge) edge.balance = balance;
    else balances.set(id, { a: Math.min(a, b), b: Math.max(a, b), balance });
  };
  for (let pass = 0; ; pass++) {
    balances.clear();
    for (const face of mesh.faces) for (let i = 0; i < face.vertices.length; i++) {
      if (budget.step()) yield;
      const a = face.vertices[i]!, b = face.vertices[(i + 1) % face.vertices.length]!;
      change(a, b, 1);
    }
    if (!balances.size) return mesh;
    if (pass === 1) break;
    mesh = yield* weldMesh(mesh, budget);
  }
  const bounds = meshBounds(mesh);
  // Match vertex-welding precision: a broader repair radius can cross a
  // positive gap that welding deliberately kept as separate boundaries.
  const span = Math.max(...subtract(bounds.max, bounds.min));
  const precision = Math.max(...bounds.min.map(n => Math.abs(n) * Number.EPSILON * 32), ...bounds.max.map(n => Math.abs(n) * Number.EPSILON * 32));
  const tolerance = Math.max(constructionTolerance.get(mesh.vertices) ?? 0, span * 1e-12, precision);
  const junctionTolerance = Math.max(span * 1e-9, precision);
  let indices: number[];
  if (mesh.closed) {
    // Only endpoints of unmatched edges can close a solid's T-junction.
    // Vertices belonging entirely to intact faces cannot balance that seam.
    const boundaryVertices = new Set<number>();
    for (const { a, b } of balances.values()) {
      if (budget.step()) yield;
      for (const index of [a, b]) if (!boundaryVertices.has(index)) {
        budget.allocate(1, 0); boundaryVertices.add(index);
      }
    }
    indices = [...boundaryVertices];
  } else {
    // Raw surfaces may deliberately supply extra points along their edges.
    budget.allocate(mesh.vertices.length, 0);
    indices = mesh.vertices.map((_, i) => i);
  }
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
      const id = `${a},${b}`;
      let inserted = replacements.get(id);
      if (!inserted && !balances.has(key(a, b))) continue;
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
            const min = group.min[axis] - tolerance, max = group.max[axis] + tolerance;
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
            if (distance <= tolerance) splits.push({ index, t });
          }
        }
        splits.sort((a, b) => a.t - b.t); inserted = splits.map(split => split.index);
        budget.allocate(inserted.length, 0); replacements.set(id, inserted); replacements.set(`${b},${a}`, [...inserted].reverse());
      }
      let previous = a;
      if (inserted.length) {
        change(a, b, -1);
        for (const index of inserted) {
          if (budget.step()) yield;
          vertices.push(index); change(previous, index, 1);
          previous = index;
        }
        change(previous, b, 1);
      }
    }
    budget.allocate(0, 1);
    const refined = { ...face, vertices };
    const precision = Math.max(face.precision ?? 0, vertices.length === face.vertices.length ? 0 : tolerance);
    if (precision) refined.precision = precision;
    faces.push(refined);
  }
  // A constructed solid can contain a branching seam whose two paths differ
  // only by clipping roundoff. Weld within each connected boundary component;
  // unrelated nearby surfaces, including positive gaps, keep their identities.
  if (mesh.closed && balances.size) {
    const adjacent = new Map<number, number[]>();
    for (const { a, b } of balances.values()) {
      if (budget.step()) yield;
      budget.allocate(2, 0);
      const first = adjacent.get(a) ?? [], second = adjacent.get(b) ?? [];
      first.push(b); second.push(a); adjacent.set(a, first); adjacent.set(b, second);
    }
    const visited = new Set<number>(), remap = new Map<number, number>();
    for (const seed of adjacent.keys()) {
      if (visited.has(seed)) continue;
      const component = [seed]; visited.add(seed);
      for (let cursor = 0; cursor < component.length; cursor++) for (const next of adjacent.get(component[cursor]!)!) {
        if (budget.step()) yield;
        if (!visited.has(next)) { visited.add(next); component.push(next); }
      }
      if (budget.step(component.length * Math.ceil(Math.log2(component.length + 1)))) yield;
      component.sort((a, b) => a - b);
      const cells = new Map<string, number[]>();
      // Index the widest local uncertainty, but admit each pair using only
      // its own crossing error. These vertices already share a broken seam.
      let componentTolerance = junctionTolerance;
      for (const index of component) {
        if (budget.step()) yield;
        componentTolerance = Math.max(componentTolerance, vertexTolerance.get(mesh.vertices[index]!) ?? 0);
      }
      for (const index of component) {
        if (budget.step(8)) yield;
        const point = mesh.vertices[index]!;
        const coordinates = point.map((n, axis) => (n - bounds.min[axis]!) / (2 * componentTolerance));
        const cell = coordinates.map(Math.floor), neighbor = coordinates.map((n, axis) => n - cell[axis]! < 0.5 ? -1 : 1);
        let selected: number | undefined, nearest = componentTolerance;
        for (let x = 0; x <= 1; x++) for (let y = 0; y <= 1; y++) for (let z = 0; z <= 1; z++) {
          for (const candidate of cells.get(`${cell[0]! + x * neighbor[0]!},${cell[1]! + y * neighbor[1]!},${cell[2]! + z * neighbor[2]!}`) ?? []) {
            if (budget.step()) yield;
            const distance = Math.hypot(...subtract(point, mesh.vertices[candidate]!));
            if (distance <= nearest && distance <= Math.max(junctionTolerance, vertexTolerance.get(point) ?? 0, vertexTolerance.get(mesh.vertices[candidate]!) ?? 0)) { nearest = distance; selected = candidate; }
          }
        }
        if (selected !== undefined) remap.set(index, selected);
        else {
          const key = cell.join(","), bucket = cells.get(key) ?? [];
          bucket.push(index); cells.set(key, bucket);
        }
      }
    }
    if (remap.size) {
      balances.clear();
      let retained = 0;
      for (const face of faces) {
        const vertices: number[] = [];
        let moved = false, precision = face.precision ?? 0;
        for (const old of face.vertices) {
          if (budget.step()) yield;
          const index = remap.get(old) ?? old;
          moved ||= index !== old;
          if (index !== old) precision = Math.max(precision, Math.hypot(...subtract(mesh.vertices[index]!, mesh.vertices[old]!)));
          if (vertices.at(-1) !== index) vertices.push(index);
        }
        if (vertices[0] === vertices.at(-1)) vertices.pop();
        if (vertices.length < 3) continue;
        face.vertices = vertices;
        if (moved) face.precision = Math.max(precision, junctionTolerance);
        faces[retained++] = face;
      }
      faces.length = retained;
      for (let i = faces.length - 1; i >= 0; i--) {
        const vertices = faces[i]!.vertices;
        for (let j = 0; j < vertices.length; j++) change(vertices[j]!, vertices[(j + 1) % vertices.length]!, 1);
      }
    }
  }
  // Boolean roundoff can leave different subdivisions along the two sides
  // of a seam. A closed, nearly collinear boundary loop identifies its own
  // vertices without crossing to unrelated points or adding a new face.
  const successors = new Map<number, number[] | undefined>();
  for (const edge of balances.values()) {
    if (budget.step()) yield;
    const a = edge.balance > 0 ? edge.a : edge.b, b = edge.balance > 0 ? edge.b : edge.a;
    if (Math.abs(edge.balance) !== 1) successors.set(a, undefined);
    else if (!successors.has(a)) { budget.allocate(1, 0); successors.set(a, [b]); }
    else if (successors.get(a)) { budget.allocate(1, 0); successors.get(a)!.push(b); }
  }
  // Multiple seam loops can share a vertex. Consume directed edges and cut
  // a loop whenever its path returns to a vertex, preserving each boundary.
  const loops: number[][] = [];
  for (const seed of successors.keys()) while (successors.get(seed)?.length) {
    if (budget.step()) yield;
    const path = [seed], positions = new Map([[seed, 0]]);
    for (;;) {
      if (budget.step()) yield;
      const next = successors.get(path[path.length - 1]!)?.pop();
      if (next === undefined) break;
      const first = positions.get(next);
      if (first === undefined) { positions.set(next, path.length); path.push(next); }
      else {
        budget.allocate(path.length - first, 0);
        loops.push(path.slice(first));
        for (let i = first + 1; i < path.length; i++) { if (budget.step()) yield; positions.delete(path[i]!); }
        path.length = first + 1;
      }
    }
  }
  const junctions = new Map<string, number[]>();
  for (const loop of loops) {
    if (budget.step()) yield;
    // Raw open surfaces retain their boundaries. The existing three-edge
    // junction repair also serves imported meshes before solid validation.
    if (loop.length < 3 || (loop.length > 3 && !mesh.closed)) continue;
    // Two farthest-point scans find the ends of a nearly straight seam.
    // Axis extrema can pick the shorter edge when end coordinates tie.
    let first = loop[0]!, last = first;
    for (let pass = 0; pass < 2; pass++) {
      first = last;
      let farthest = -1;
      for (const index of loop) {
        if (budget.step()) yield;
        const delta = subtract(mesh.vertices[index]!, mesh.vertices[first]!), distance = dot(delta, delta);
        if (distance > farthest) { farthest = distance; last = index; }
      }
    }
    const start = mesh.vertices[first]!, direction = subtract(mesh.vertices[last]!, start), length2 = dot(direction, direction);
    if (!length2) continue;
    const positions = new Map<number, number>();
    for (const index of loop) {
      if (budget.step()) yield;
      const relative = subtract(mesh.vertices[index]!, start), t = dot(relative, direction) / length2;
      // A shallow cut can amplify rounding far beyond the global seam radius.
      // Only this connected solid boundary may use its recorded crossing error.
      const error = mesh.closed ? (vertexTolerance.get(mesh.vertices[index]!) ?? 0)
        + (1 - t) * (vertexTolerance.get(mesh.vertices[first]!) ?? 0)
        + t * (vertexTolerance.get(mesh.vertices[last]!) ?? 0) : 0;
      if (t < 0 || t > 1 || Math.hypot(relative[0] - t * direction[0], relative[1] - t * direction[1], relative[2] - t * direction[2]) > Math.max(junctionTolerance, error)) break;
      positions.set(index, t);
    }
    if (positions.size !== loop.length) continue;
    if (budget.step(loop.length * Math.ceil(Math.log2(loop.length)))) yield;
    const ordered = [...loop].sort((a, b) => positions.get(a)! - positions.get(b)!);
    const ranks = new Map(ordered.map((index, rank) => [index, rank]));
    for (let i = 0; i < loop.length; i++) {
      if (budget.step()) yield;
      const a = loop[i]!, b = loop[(i + 1) % loop.length]!, from = ranks.get(a)!, to = ranks.get(b)!, inserted: number[] = [];
      const step = from < to ? 1 : -1;
      for (let rank = from + step; rank !== to; rank += step) {
        if (budget.step()) yield;
        const index = ordered[rank]!;
        if (positions.get(index)! > Math.min(positions.get(a)!, positions.get(b)!) && positions.get(index)! < Math.max(positions.get(a)!, positions.get(b)!)) inserted.push(index);
      }
      if (inserted.length) {
        budget.allocate(inserted.length * 2, 0);
        junctions.set(`${a},${b}`, inserted);
        junctions.set(`${b},${a}`, [...inserted].reverse());
      }
    }
  }
  if (junctions.size) for (const face of faces) for (let i = face.vertices.length - 1; i >= 0; i--) {
    if (budget.step()) yield;
    const inserted = junctions.get(`${face.vertices[i]},${face.vertices[(i + 1) % face.vertices.length]}`);
    if (inserted) {
      if (budget.step(face.vertices.length + 2 * inserted.length)) yield;
      budget.allocate(inserted.length, 0);
      const start = mesh.vertices[face.vertices[i]!]!, direction = subtract(mesh.vertices[face.vertices[(i + 1) % face.vertices.length]!]!, start);
      const length2 = dot(direction, direction);
      let precision = Math.max(face.precision ?? 0, junctionTolerance);
      for (const index of inserted) {
        const relative = subtract(mesh.vertices[index]!, start), t = dot(relative, direction) / length2;
        precision = Math.max(precision, Math.hypot(relative[0] - t * direction[0], relative[1] - t * direction[1], relative[2] - t * direction[2]));
      }
      // Avoid spreading a potentially large boundary into function arguments.
      face.vertices = face.vertices.slice(0, i + 1).concat(inserted, face.vertices.slice(i + 1));
      face.precision = precision;
    }
  }
  return { ...mesh, faces };
}
