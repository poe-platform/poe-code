import type { GeometryBudget } from "./geometry-budget.js";
import { subtract, type Mesh, type Region, type Vec2, type Vec3 } from "./mesh.js";
import { cosDegrees, sinDegrees } from "./math.js";
import { boundaryEdges, triangulateRegion } from "./triangulate.js";
import { weldMesh } from "./topology.js";
import { booleanRegion, regionArea } from "./regions.js";

export function* linearExtrude(region: Region, height: number, direction: Vec3, center: boolean, twist: number, slices: number | undefined, scale: Vec2, segments: number | undefined, quality: [number, number, number], budget: GeometryBudget): Generator<void, Mesh> {
  const result: Mesh = { dimension: 3, vertices: [], faces: [] };
  if (![height, twist, ...scale, ...direction].every(Number.isFinite) || height <= 0 || direction[2] <= 0) return result;
  scale = [Math.max(0, scale[0]), Math.max(0, scale[1])];
  region = yield* booleanRegion("union", region, { dimension: 2, contours: [] }, budget);
  // A straight, uniformly tapered convex profile is a convex solid. The
  // normalized single contour is simple and has material on its left.
  if (twist === 0 && scale[0] === scale[1] && region.contours.length === 1) {
    const contour = region.contours[0]!;
    result.convex = true;
    for (let i = 0; i < contour.length; i++) {
      if (budget.step()) yield;
      const a = contour[i]!, b = contour[(i + 1) % contour.length]!, c = contour[(i + 2) % contour.length]!;
      if ((b[0] - a[0]) * (c[1] - b[1]) - (b[1] - a[1]) * (c[0] - b[0]) < 0) { result.convex = false; break; }
    }
  }
  if (slices === undefined || !Number.isFinite(slices)) {
    let radius = 0, taper = 0;
    for (const contour of region.contours) for (const point of contour) {
      if (budget.step()) yield;
      radius = Math.max(radius, Math.hypot(...point));
      if (scale[0] !== scale[1]) taper = Math.max(taper, Math.hypot(point[0] * (scale[0] - 1), point[1] * (scale[1] - 1), height));
    }
    const start = Math.abs(twist) * Math.PI / 180 * radius, end = start * Math.max(...scale);
    const integral = (x: number): number => (x * Math.hypot(x, height) + height * height * Math.asinh(x / height)) / 2;
    const length = start === end ? Math.hypot(start, height) : (integral(end) - integral(start)) / (end - start);
    slices = twist === 0 ? 1 : Math.max(1, Math.ceil(quality[0] > 0 ? Math.abs(twist) * quality[0] / 360 : Math.min(Math.abs(twist) / Math.max(0.01, quality[1]), length / Math.max(0.01, quality[2]))));
    // Unequal scaling makes slanted profile edges sweep nonplanar sides.
    // Their longest corner path supplies a separate minimum slice count.
    if (scale[0] !== scale[1]) slices = Math.max(slices, quality[0] > 0 ? Math.trunc(quality[0]) : Math.ceil(taper / Math.max(0.01, quality[2])));
  }
  slices = Math.max(1, Math.trunc(slices));
  if (!Number.isSafeInteger(slices) || slices < 1) throw new RangeError("extrusion slices must be a positive integer");
  const refined: Region = { dimension: 2, contours: [] };
  for (const contour of region.contours) {
    const automatic = segments === undefined && quality[0] <= 0 && (twist !== 0 || scale[0] !== scale[1]);
    // Subdividing straight, uniformly scaled sides does not change their
    // shape, but rounded intermediate points can leave the original plane.
    const target = segments ?? (twist === 0 && scale[0] === scale[1] ? contour.length
      : quality[0] > 0 ? quality[0] : automatic ? Math.ceil(360 / Math.max(0.01, quality[1])) : contour.length);
    if (!Number.isFinite(target) || target < 0) throw new RangeError("extrusion segments must be finite and nonnegative");
    const lengths: number[] = [];
    for (let i = 0; i < contour.length; i++) {
      if (budget.step()) yield;
      const a = contour[i]!, b = contour[(i + 1) % contour.length]!;
      const x = b[0] - a[0], y = b[1] - a[1];
      let length = Math.hypot(x, y) * Math.max(1, scale[0]);
      // Unequal scaling acts after rotation: an edge can be longest at an
      // interior slice. Uniform scaling has an exact endpoint shortcut.
      if (scale[0] !== scale[1] && target > contour.length) {
        length = Math.hypot(x, y);
        for (let layer = 1; layer <= slices; layer++) {
          if (budget.step()) yield;
          const t = layer / slices, c = cosDegrees(-twist * t), s = sinDegrees(-twist * t);
          length = Math.max(length, Math.hypot((x * c - y * s) * (1 + (scale[0] - 1) * t), (x * s + y * c) * (1 + (scale[1] - 1) * t)));
        }
      }
      lengths.push(length);
    }
    const subdivisions = lengths.map(length => automatic ? Math.max(1, Math.ceil(length / Math.max(0.01, quality[2]))) : 1);
    let total = subdivisions.reduce((sum, count) => sum + count, 0);
    const refine = !automatic || total >= Math.max(contour.length, Math.floor(target));
    if (refine) { subdivisions.fill(1); total = contour.length; }
    budget.allocate(Math.max(contour.length, Math.ceil(target)), 0);
    while (refine && total < Math.floor(target)) {
      let longest = 0;
      for (let i = 1; i < contour.length; i++) {
        if (budget.step()) yield;
        if (lengths[i]! / (subdivisions[i]! + 0.5) > lengths[longest]! / (subdivisions[longest]! + 0.5)) longest = i;
      }
      // Native splitOutlineByFn groups split scores within 0.1%, even when
      // the original edge lengths or subdivision counts differ.
      const score = lengths[longest]! / (subdivisions[longest]! + 0.5);
      const equal: number[] = [];
      for (let i = 0; i < contour.length; i++) {
        if (budget.step()) yield;
        if (lengths[i]! / (subdivisions[i]! + 0.5) >= score * 0.999) equal.push(i);
      }
      if (total + equal.length > Math.floor(target)) break;
      for (const i of equal) subdivisions[i] = subdivisions[i]! + 1;
      total += equal.length;
    }
    const points: Vec2[] = [];
    for (let i = 0; i < contour.length; i++) {
      const a = contour[i]!, b = contour[(i + 1) % contour.length]!;
      const count = subdivisions[i]!;
      budget.allocate(count, 0);
      for (let j = 0; j < count; j++) {
        if (budget.step()) yield;
        points.push([a[0] + (b[0] - a[0]) * j / count, a[1] + (b[1] - a[1]) * j / count]);
      }
    }
    refined.contours.push(points);
  }
  const cap = yield* triangulateRegion(refined, budget), points: Vec2[] = [], boundary: [number, number, boolean][] = [];
  const profileIndices = new Map<string, number>();
  for (const contour of refined.contours) {
    const start = points.length, preferFirst = (regionArea(contour) < 0) === (twist <= 0);
    for (let i = 0; i < contour.length; i++) {
      if (budget.step()) yield;
      const point = contour[i]!;
      profileIndices.set(`${point[0]},${point[1]}`, points.length);
      boundary.push([points.length, start + (i + 1) % contour.length, preferFirst]); points.push(point);
    }
  }
  const capSplits: [number, number, number[]][] = [], sideSplits = new Map<string, number[]>();
  if (twist === 0 && scale[0] === 1 && scale[1] === 1) {
    // Walk the known cap boundary between original profile vertices. This
    // recovers its edge splits without searching mesh coordinates globally.
    const edges = yield* boundaryEdges(cap, budget), next = new Map(edges);
    const profiles: (number | undefined)[] = [];
    for (const [x, y] of cap.vertices) {
      if (budget.step()) yield;
      profiles.push(profileIndices.get(`${x},${y}`));
    }
    for (const [a, b] of edges) {
      if (budget.step()) yield;
      if (profiles[a] === undefined || profiles[b] !== undefined) continue;
      const split: number[] = [];
      let end = b;
      while (profiles[end] === undefined && next.has(end)) {
        if (budget.step()) yield;
        split.push(end);
        const following = next.get(end)!;
        next.delete(end); end = following;
      }
      if (profiles[end] !== undefined) capSplits.push([profiles[a]!, profiles[end]!, split]);
    }
  }
  const count = points.length;
  budget.allocate(count * (slices + 1), cap.faces.length * 2 + boundary.length * slices * 2);
  for (let layer = 0; layer <= slices; layer++) {
    const t = layer / slices, c = cosDegrees(-twist * t), s = sinDegrees(-twist * t), distance = (t - (center ? 0.5 : 0)) * height;
    for (const point of points) {
      if (budget.step()) yield;
      const [x, y] = point;
      result.vertices.push([(x * c - y * s) * (1 + (scale[0] - 1) * t), (x * s + y * c) * (1 + (scale[1] - 1) * t), distance]);
    }
  }
  // Cap decomposition may introduce points on the profile's edges. Keep
  // those points at the two ends: propagating them through the intermediate
  // rings changes the polygonal approximation of a twisted side surface.
  for (const layer of [0, slices]) {
    const indices: number[] = [], t = layer / slices, c = cosDegrees(-twist * t), s = sinDegrees(-twist * t);
    for (const [x, y] of cap.vertices) {
      if (budget.step()) yield;
      const profile = profileIndices.get(`${x},${y}`);
      if (profile !== undefined) indices.push(profile + layer * count);
      else {
        budget.allocate(1, 0); indices.push(result.vertices.length);
        result.vertices.push([(x * c - y * s) * (1 + (scale[0] - 1) * t), (x * s + y * c) * (1 + (scale[1] - 1) * t), (t - (center ? 0.5 : 0)) * height]);
      }
    }
    for (const face of cap.faces) {
      if (budget.step()) yield;
      const vertices = face.vertices.map(i => indices[i]!);
      result.faces.push({ vertices: layer === 0 ? vertices.reverse() : vertices });
    }
    for (const [a, b, split] of capSplits) {
      if (budget.step(split.length)) yield;
      budget.allocate(split.length, 0);
      const vertices = split.map(i => indices[i]!);
      sideSplits.set(layer === 0 ? `${a},${b}` : `${b + layer * count},${a + layer * count}`, layer === 0 ? vertices : vertices.reverse());
    }
  }
  for (let layer = 0; layer < slices; layer++) for (const [a, b, preferFirst] of boundary) {
    if (budget.step()) yield;
    const bottomA = a + layer * count, bottomB = b + layer * count, topA = bottomA + count, topB = bottomB + count;
    const bottom = sideSplits.get(`${bottomA},${bottomB}`) ?? [], top = sideSplits.get(`${topB},${topA}`) ?? [];
    const firstEdge = subtract(result.vertices[bottomA]!, result.vertices[topB]!), secondEdge = subtract(result.vertices[bottomB]!, result.vertices[topA]!);
    const first = Math.hypot(firstEdge[0], firstEdge[1]), second = Math.hypot(secondEdge[0], secondEdge[1]);
    // A collapsed end ring uses the longer diagonal; ordinary rings use
    // the shorter one. Native treats profile-plane lengths within 1e-5
    // relative error as tied, following the contour and twist direction.
    // Both diagonals span the same height; including it changes that tie.
    if (Math.abs(first - second) <= Math.min(first, second) * 1e-5 ? preferFirst : layer === slices - 1 && scale.includes(0) ? first > second : first < second)
      result.faces.push({ vertices: [bottomA, ...bottom, bottomB, topB] }, { vertices: [bottomA, topB, ...top, topA] });
    else result.faces.push({ vertices: [bottomA, ...bottom, bottomB, topA] }, { vertices: [bottomB, topB, ...top, topA] });
  }
  // Native diagonal selection precedes the oblique extrusion transform.
  if (direction[0] !== 0 || direction[1] !== 0 || direction[2] !== 1) for (const point of result.vertices) {
    if (budget.step()) yield;
    point[0] += point[2] * direction[0]; point[1] += point[2] * direction[1]; point[2] *= direction[2];
  }
  if (result.faces.length) result.closed = true;
  return scale.includes(0) ? yield* weldMesh(result, budget) : result;
}

export function* rotateExtrude(region: Region, angle: number, start: number, segments: number, budget: GeometryBudget): Generator<void, Mesh> {
  const result: Mesh = { dimension: 3, vertices: [], faces: [] };
  angle = Math.max(-360, Math.min(360, angle));
  const closed = Math.abs(angle) === 360;
  let cap: Mesh;
  let boundary: [number, number][];
  if (closed) {
    region = yield* booleanRegion("union", region, { dimension: 2, contours: [] }, budget);
    // A full revolution has no end caps. Sweep the normalized contours
    // directly instead of copying a cap's unused interior vertices into every ring.
    cap = { dimension: 3, vertices: [], faces: [] };
    boundary = [];
    for (const contour of region.contours) {
      const start = cap.vertices.length;
      budget.allocate(contour.length, 0);
      for (let i = 0; i < contour.length; i++) {
        if (budget.step()) yield;
        const point = contour[i]!;
        cap.vertices.push([point[0], point[1], 0]);
        boundary.push([start + i, start + (i + 1) % contour.length]);
      }
    }
  } else {
    cap = yield* triangulateRegion(region, budget);
    boundary = yield* boundaryEdges(cap, budget);
  }
  const negative = cap.vertices.some(p => p[0] < 0);
  const count = cap.vertices.length, rings = closed ? segments : segments + 1;
  budget.allocate(count * rings, boundary.length * segments + (closed ? 0 : cap.faces.length * 2));
  for (let ring = 0; ring < rings; ring++) {
    const c = cosDegrees(start + angle * ring / segments), s = sinDegrees(start + angle * ring / segments);
    for (const [radius, z] of cap.vertices) {
      if (budget.step()) yield;
      result.vertices.push([radius * c, radius * s, z]);
    }
  }
  for (let ring = 0; ring < segments; ring++) for (const [a, b] of boundary) {
    if (budget.step()) yield;
    const a0 = a + ring * count, b0 = b + ring * count, a1 = a + (ring + 1) % rings * count, b1 = b + (ring + 1) % rings * count;
    // A straight profile edge swept between two angular samples is planar.
    // Keep that face intact so subsequent Booleans do not split its diagonal.
    result.faces.push({ vertices: [a0, a1, b1, b0] });
  }
  if (!closed) for (const face of cap.faces) {
    if (budget.step()) yield;
    result.faces.push(face, { vertices: face.vertices.map(i => i + segments * count).reverse() });
  }
  if ((angle < 0) !== negative) for (const face of result.faces) face.vertices.reverse();
  if (result.faces.length) result.closed = true;
  return yield* weldMesh(result, budget);
}
