import type { GeometryBudget } from "./geometry-budget.js";
import { meshBounds, subtract, type Mesh, type Region, type Vec2 } from "./mesh.js";
import { booleanRegion, unionRegions, regionArea } from "./regions.js";
import { convexHull } from "./hull.js";
import { triangulateFace } from "./topology.js";

export function* projectMesh(mesh: Mesh, cut: boolean, budget: GeometryBudget): Generator<void, Region> {
  const regions: Region[] = [];
  if (!mesh.vertices.length) return { dimension: 2, contours: [] };
  if (mesh.convex && !cut) {
    const points: Vec2[] = [];
    budget.allocate(mesh.vertices.length, 0);
    for (const point of mesh.vertices) { if (budget.step()) yield; points.push([point[0], point[1]]); }
    return (yield* convexHull([{ dimension: 2, contours: [points] }], budget)) as Region;
  }
  const bounds = meshBounds(mesh), epsilon = Math.max(...subtract(bounds.max, bounds.min).map(n => n * 1e-10), ...bounds.min.map(n => Math.abs(n) * Number.EPSILON * 16), ...bounds.max.map(n => Math.abs(n) * Number.EPSILON * 16));
  const vertices: Vec2[] = [], ids = new Map<string, number[]>(), segments = new Map<string, [number, number]>();
  const vertex = (point: Vec2): number => {
    const x = Math.floor((point[0] - bounds.min[0]) / epsilon), y = Math.floor((point[1] - bounds.min[1]) / epsilon);
    let nearest: number | undefined, distance = epsilon;
    // Intersections computed from opposite edge directions can fall on either
    // side of a cell boundary. Join by distance, not by the rounded cell alone.
    for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) {
      for (const id of ids.get(`${x + dx},${y + dy}`) ?? []) {
        const candidate = vertices[id]!, separation = Math.hypot(point[0] - candidate[0], point[1] - candidate[1]);
        if (separation <= distance) { nearest = id; distance = separation; }
      }
    }
    if (nearest !== undefined) return nearest;
    budget.allocate(1, 0);
    const id = vertices.length, key = `${x},${y}`, bucket = ids.get(key) ?? [];
    vertices.push(point); bucket.push(id); ids.set(key, bucket);
    return id;
  };
  for (const face of mesh.faces) {
    if (budget.step(face.vertices.length)) yield;
    const points = face.vertices.map(i => mesh.vertices[i]!);
    if (!cut || points.every(p => Math.abs(p[2]) <= epsilon)) {
      const contour: Vec2[] = points.map(p => [p[0], p[1]]);
      const area = regionArea(contour);
      let longestEdge = 0;
      for (let i = 0; i < contour.length; i++) {
        const a = contour[i]!, b = contour[(i + 1) % contour.length]!;
        longestEdge = Math.max(longestEdge, Math.hypot(b[0] - a[0], b[1] - a[1]));
      }
      // An edge-on face can acquire tiny area from CSG rounding. Compare
      // its projected width to the length tolerance before building regions.
      if (cut && area < 0) contour.reverse();
      if (area > epsilon * longestEdge || cut && Math.abs(area) > epsilon * longestEdge)
        regions.push({ dimension: 2, contours: [contour] });
      continue;
    }
    if (points.every(p => p[2] > epsilon) || !points.some(p => p[2] > epsilon)) continue;
    // A polygon can meet the cutting plane at several collinear boundary
    // vertices, or in separate spans. Triangles give unambiguous segments
    // without dropping subdivided edges or bridging a concave face's gaps.
    for (const triangle of yield* triangulateFace(mesh, face, budget)) {
      const points = triangle.vertices.map(i => mesh.vertices[i]!);
      // Trace the section from above. Negative-side end faces are already
      // represented by the coplanar regions; their side edges would add
      // internal branches where solids meet on the cutting plane.
      if (!points.some(p => p[2] > epsilon)) continue;
      const intersections: number[] = [];
      for (let i = 0; i < points.length; i++) {
        const a = points[i]!, b = points[(i + 1) % points.length]!;
        if (Math.abs(a[2]) <= epsilon) intersections.push(vertex([a[0], a[1]]));
        if (a[2] < -epsilon && b[2] > epsilon || a[2] > epsilon && b[2] < -epsilon) {
          const t = -a[2] / (b[2] - a[2]);
          intersections.push(vertex([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]));
        }
      }
      const unique = [...new Set(intersections)];
      if (unique.length === 2) { const a = Math.min(unique[0]!, unique[1]!), b = Math.max(unique[0]!, unique[1]!); segments.set(`${a},${b}`, [a, b]); }
    }
  }
  const adjacent = new Map<number, number[]>();
  for (const [a, b] of segments.values()) for (const [start, end] of [[a, b], [b, a]]) { const list = adjacent.get(start!) ?? []; list.push(end!); adjacent.set(start!, list); }
  const contours: Vec2[][] = [];
  const key = (a: number, b: number): string => `${Math.min(a, b)},${Math.max(a, b)}`;
  while (segments.size) {
    const [first, second] = segments.values().next().value!;
    let start = first, end = second;
    const contour: Vec2[] = [];
    for (;;) {
      if (budget.step()) yield;
      contour.push(vertices[start]!); segments.delete(key(start, end));
      if (end === first) break;
      const next = adjacent.get(end)?.find(i => segments.has(key(end, i)));
      if (next === undefined) throw new Error("Projection cross section has an open boundary");
      start = end; end = next;
    }
    if (contour.length >= 3) contours.push(contour);
  }
  if (contours.length) regions.push(yield* booleanRegion("union", { dimension: 2, contours }, { dimension: 2, contours: [] }, budget));
  return yield* unionRegions(regions, budget);
}
