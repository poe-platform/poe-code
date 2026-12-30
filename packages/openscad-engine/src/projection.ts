import type { GeometryBudget } from "./geometry-budget.js";
import { meshBounds, subtract, type Mesh, type Region, type Vec2 } from "./mesh.js";
import { unionRegions, regionArea } from "./regions.js";
import { convexHull } from "./hull.js";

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
  const vertices: Vec2[] = [], ids = new Map<string, number>(), segments = new Map<string, [number, number]>();
  const vertex = (point: Vec2): number => {
    const key = `${Math.round((point[0] - bounds.min[0]) / epsilon)},${Math.round((point[1] - bounds.min[1]) / epsilon)}`;
    let id = ids.get(key);
    if (id === undefined) { budget.allocate(1, 0); id = vertices.length; vertices.push(point); ids.set(key, id); }
    return id;
  };
  for (const face of mesh.faces) {
    if (budget.step(face.vertices.length)) yield;
    const points = face.vertices.map(i => mesh.vertices[i]!);
    if (!cut || points.every(p => Math.abs(p[2]) <= epsilon)) {
      const contour: Vec2[] = points.map(p => [p[0], p[1]]);
      if (regionArea(contour) > epsilon * epsilon || cut && Math.abs(regionArea(contour)) > epsilon * epsilon)
        regions.push({ dimension: 2, contours: [contour] });
      continue;
    }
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
  if (contours.length) regions.push({ dimension: 2, contours });
  return yield* unionRegions(regions, budget);
}
