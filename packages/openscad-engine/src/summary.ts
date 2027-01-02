import { GeometryBudget, type GeometryOptions } from "./geometry-budget.js";
import type { Geometry, Vec2, Vec3 } from "./mesh.js";

export type GeometrySummary = {
  dimensions: 2;
  contours: number;
  convex: boolean;
  bounding_box?: { min: Vec2; max: Vec2; size: Vec2 };
} | {
  dimensions: 3;
  vertices: number;
  facets: number;
  triangular: boolean;
  convex: boolean;
  bounding_box?: { min: Vec3; max: Vec3; size: Vec3 };
};

/** Inspect the model itself; preview backgrounds and highlights are excluded. */
export async function summarizeGeometry(geometry: Geometry | undefined, options: GeometryOptions = {}): Promise<GeometrySummary | undefined> {
  const budget = new GeometryBudget(options);
  if (!geometry) return undefined;
  if (geometry.dimension === 3) {
    budget.allocate(geometry.vertices.length, geometry.faces.length);
    const min: Vec3 = [Infinity, Infinity, Infinity], max: Vec3 = [-Infinity, -Infinity, -Infinity];
    for (const point of geometry.vertices) {
      if (budget.step()) await new Promise<void>(resolve => setTimeout(resolve, 0));
      for (const axis of [0, 1, 2] as const) {
        min[axis] = Math.min(min[axis], point[axis]); max[axis] = Math.max(max[axis], point[axis]);
      }
    }
    let triangular = true;
    for (const face of geometry.faces) {
      if (budget.step()) await new Promise<void>(resolve => setTimeout(resolve, 0));
      if (face.vertices.length !== 3) triangular = false;
    }
    options.signal?.throwIfAborted();
    return { dimensions: 3, vertices: geometry.vertices.length, facets: geometry.faces.length,
      triangular, convex: geometry.convex ?? false,
      ...(geometry.vertices.length ? { bounding_box: { min, max, size: [max[0] - min[0], max[1] - min[1], max[2] - min[2]] as Vec3 } } : {}) };
  }
  const min: Vec2 = [Infinity, Infinity], max: Vec2 = [-Infinity, -Infinity];
  let convex = geometry.contours.length === 1, direction = 0, vertices = 0;
  budget.allocate(0, geometry.contours.length);
  for (const contour of geometry.contours) {
    if (budget.step()) await new Promise<void>(resolve => setTimeout(resolve, 0));
    budget.allocate(contour.length, 0); vertices += contour.length;
    if (contour.length < 3) convex = false;
    for (let i = 0; i < contour.length; i++) {
      if (budget.step()) await new Promise<void>(resolve => setTimeout(resolve, 0));
      const point = contour[i]!;
      for (const axis of [0, 1] as const) {
        min[axis] = Math.min(min[axis], point[axis]); max[axis] = Math.max(max[axis], point[axis]);
      }
      if (convex) {
        const next = contour[(i + 1) % contour.length]!, last = contour[(i + 2) % contour.length]!;
        const turn = Math.sign((next[0] - point[0]) * (last[1] - next[1]) - (next[1] - point[1]) * (last[0] - next[0]));
        if (turn && direction && turn !== direction) convex = false;
        if (turn) direction = turn;
      }
    }
  }
  options.signal?.throwIfAborted();
  return { dimensions: 2, contours: geometry.contours.length, convex: convex && direction !== 0,
    ...(vertices ? { bounding_box: { min, max, size: [max[0] - min[0], max[1] - min[1]] as Vec2 } } : {}) };
}
