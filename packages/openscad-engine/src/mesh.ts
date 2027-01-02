import type { GeometryBudget } from "./geometry-budget.js";

export type Vec3 = [number, number, number];
export type Vec2 = [number, number];
export type Color = [number, number, number, number];
export interface Face { vertices: number[]; color?: Color; cut?: boolean;
  /** Maximum displacement introduced while refining this boundary. */
  precision?: number;
}
/** Debugging operands are renderable, but are not an evaluated solid or region. */
export interface PreviewGeometry { dimension: 2 | 3; preview: PreviewLayers & { mesh: Mesh; thrownTogether: true } }
export interface PreviewLayers { thrownTogether?: boolean; mesh?: Mesh; backgrounds: Geometry[]; highlights: Geometry[] }
export interface Mesh { preview?: PreviewLayers; dimension: 3; vertices: Vec3[]; faces: Face[]; convex?: boolean;
  /** Proven closed by construction, even when indexed faces contain T-junctions. */
  closed?: boolean;
  /** Maximum displacement introduced while constructing the vertex buffer. */
  precision?: number;
}
export interface Region { preview?: PreviewLayers; dimension: 2; contours: Vec2[][]; color?: Color }
export type Geometry = Mesh | Region;
export type Matrix = [Vec3, Vec3, Vec3, Vec3];

// Some constructors approximate their input boundary. Later clipping must
// respect that accuracy; color changes retain the same vertex buffer.
export const constructionTolerance = new WeakMap<Vec3[], number>();
// A shallow plane crossing amplifies arithmetic error along its edge. Keep
// that local uncertainty for seam repair without widening unrelated surfaces.
export const vertexTolerance = new WeakMap<Vec3, number>();
// Affine arithmetic error is an input to a later plane crossing. Keep it
// separate from the already-conditioned allowance used to repair seams.
export const transformRoundoff = new WeakMap<Vec3, number>();
// Zero-volume surfaces retain points for hulls and raw exports, but do not
// contribute material to solid operations. Colors share the vertex buffer.
export const collapsedVertices = new WeakSet<Vec3[]>();

export function subtract(a: Vec3, b: Vec3): Vec3 { return [a[0] - b[0], a[1] - b[1], a[2] - b[2]]; }
export function dot(a: Vec3, b: Vec3): number { return a[0] * b[0] + a[1] * b[1] + a[2] * b[2]; }
export function cross(a: Vec3, b: Vec3): Vec3 { return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]; }
/** The shortest edge avoids subtracting nearly equal products in thin facets.
 * Cyclic endpoint order preserves the triangle's orientation and area. */
export function triangleCross(a: Vec3, b: Vec3, c: Vec3): Vec3 {
  const ab = subtract(b, a), bc = subtract(c, b), ca = subtract(a, c);
  const first = dot(ab, ab), second = dot(bc, bc), third = dot(ca, ca);
  return first <= second && first <= third ? cross(ab, subtract(c, a))
    : second <= third ? cross(bc, subtract(a, b)) : cross(ca, subtract(b, c));
}
export function normalize(vector: Vec3): Vec3 {
  const length = Math.hypot(...vector);
  return length === 0 ? [0, 0, 0] : [vector[0] / length, vector[1] / length, vector[2] / length];
}

export function meshBounds(mesh: Mesh): { min: Vec3; max: Vec3 } {
  const min: Vec3 = [Infinity, Infinity, Infinity], max: Vec3 = [-Infinity, -Infinity, -Infinity];
  for (const vertex of mesh.vertices) for (const axis of [0, 1, 2] as const) {
    min[axis] = Math.min(min[axis], vertex[axis]); max[axis] = Math.max(max[axis], vertex[axis]);
  }
  return { min, max };
}

export function meshVolume(mesh: Mesh): number {
  let volume = 0;
  // Translate to a nearby origin to keep small solids at large coordinates stable.
  const origin = mesh.vertices[0];
  if (!origin) return 0;
  for (const face of mesh.faces) {
    const first = subtract(mesh.vertices[face.vertices[0]!]!, origin);
    for (let i = 1; i + 1 < face.vertices.length; i++)
      volume += dot(first, cross(subtract(mesh.vertices[face.vertices[i]!]!, origin), subtract(mesh.vertices[face.vertices[i + 1]!]!, origin))) / 6;
  }
  return volume;
}

/** Affine matrix stored as three columns followed by the translation vector. */
export function* transformMesh(mesh: Mesh, matrix: Matrix, budget: GeometryBudget): Generator<void, Mesh> {
  budget.allocate(mesh.vertices.length, 0);
  const rows = Math.max(...[0, 1, 2].map(axis => Math.abs(matrix[0][axis]!) + Math.abs(matrix[1][axis]!) + Math.abs(matrix[2][axis]!)));
  const columns = Math.max(...matrix.slice(0, 3).map(column => column.reduce((sum, value) => sum + Math.abs(value), 0)));
  const amplification = Math.sqrt(rows * columns);
  const vertices: Vec3[] = [];
  for (const point of mesh.vertices) {
    if (budget.step()) yield;
    const transformed: Vec3 = [0, 0, 0];
    for (const axis of [0, 1, 2] as const) transformed[axis] = matrix[0][axis] * point[0] + matrix[1][axis] * point[1] + matrix[2][axis] * point[2] + matrix[3][axis];
    if (!transformed.every(Number.isFinite)) throw new RangeError("non-finite transformed geometry");
    // Cancellation in a rotation can leave a tiny coordinate even when its
    // source terms are large. A later shallow cut amplifies that rounding.
    const roundoff = Number.EPSILON * 8 * Math.hypot(...[0, 1, 2].map(axis =>
      Math.abs(matrix[0][axis]! * point[0]) + Math.abs(matrix[1][axis]! * point[1]) + Math.abs(matrix[2][axis]! * point[2]) + Math.abs(matrix[3][axis]!)));
    const inherited = (transformRoundoff.get(point) ?? 0) * amplification + roundoff;
    if (inherited) transformRoundoff.set(transformed, inherited);
    const precision = (vertexTolerance.get(point) ?? 0) * amplification + roundoff;
    if (precision) vertexTolerance.set(transformed, precision);
    vertices.push(transformed);
  }
  const reflected = dot(matrix[0], cross(matrix[1], matrix[2])) < 0;
  const tolerance = constructionTolerance.get(mesh.vertices);
  if (tolerance !== undefined) {
    constructionTolerance.set(vertices, tolerance * amplification);
  }
  // Translation and orientation-preserving axis permutations retain both
  // winding and precision. Their face buffer needs no traversal or copy.
  if (!reflected && amplification === 1) return { ...mesh, vertices };
  const faces: Face[] = [];
  for (const face of mesh.faces) {
    if (budget.step()) yield;
    const precision = face.precision;
    if (!reflected && precision === undefined) { faces.push(face); continue; }
    budget.allocate(0, 1);
    const transformed = { ...face, vertices: reflected ? [...face.vertices].reverse() : face.vertices };
    if (precision !== undefined) transformed.precision = precision * amplification;
    faces.push(transformed);
  }
  return { ...mesh, vertices, faces };
}
