import type { GeometryBudget } from "./geometry-budget.js";
import type { DisplayMesh } from "./display.js";
import { cross, dot, normalize, subtract, type Color, type Geometry, type PreviewGeometry, type Vec3 } from "./mesh.js";
import type { RenderOptions } from "./render.js";
import { triangulateFace } from "./topology.js";

export interface DisplayLine { a: Vec3; b: Vec3; color: Color; overlay: boolean }

/** Both renderers use the same visible mesh edges and planar boundary segments. */
export function* displayLines(geometry: Geometry | PreviewGeometry, models: readonly DisplayMesh[], options: Pick<RenderOptions, "edges" | "color" | "cutColor" | "contourColor" | "backgroundObjectColor" | "highlightColor">, budget: GeometryBudget): Generator<void | DisplayLine> {
  if (options.edges && (geometry.dimension === 3 || geometry.preview)) for (const { mesh, kind } of models) {
    const edges = new Map<string, { a: number; b: number; normal: Vec3; color: Color; count: number; crease: boolean }>();
    for (const face of mesh.faces) for (const polygon of geometry.preview ? [face] : yield* triangulateFace(mesh, face, budget)) {
      const first = mesh.vertices[polygon.vertices[0]!]!, sum: Vec3 = [0,0,0];
      for (let index = 1; index + 1 < polygon.vertices.length; index++) {
        if (budget.step()) yield;
        const normal = cross(subtract(mesh.vertices[polygon.vertices[index]!]!, first), subtract(mesh.vertices[polygon.vertices[index + 1]!]!, first));
        for (const axis of [0,1,2]) sum[axis] = sum[axis]! + normal[axis]!;
      }
      const normal = normalize(sum);
      if (normal.every(value => value === 0)) continue;
      const material = kind === "highlight" ? options.highlightColor ?? [1,0.32,0.32,0.5]
        : face.color ?? (kind === "background" ? options.backgroundObjectColor ?? [180/255,180/255,180/255,0.5]
          : (face.cut ? options.cutColor : undefined) ?? options.color ?? [1,0.67,0.17,1]);
      const color: Color = [(material[0]! + 1) / 2, (material[1]! + 1) / 2, (material[2]! + 1) / 2, material[3]!];
      for (let index = 0; index < polygon.vertices.length; index++) {
        if (budget.step()) yield;
        const a = polygon.vertices[index]!, b = polygon.vertices[(index + 1) % polygon.vertices.length]!, key = a < b ? `${a},${b}` : `${b},${a}`;
        const previous = edges.get(key);
        if (previous) {
          previous.count++;
          previous.crease ||= dot(previous.normal,normal) < 1 - 1e-10 || color.some((value,index) => value !== previous.color[index]);
        } else {
          budget.allocate(2,0);
          edges.set(key,{a,b,normal,color,count:1,crease:false});
        }
      }
    }
    for (const edge of edges.values()) {
      if (budget.step()) yield;
      if (!geometry.preview || edge.count !== 2 || edge.crease)
        yield { a: mesh.vertices[edge.a]!, b: mesh.vertices[edge.b]!, color: edge.color, overlay: false };
    }
  }
  if ("contours" in geometry && options.contourColor) for (const contour of geometry.contours) for (let index = 0; index < contour.length; index++) {
    if (budget.step()) yield;
    budget.allocate(2,0);
    const a = contour[index]!, b = contour[(index + 1) % contour.length]!;
    yield { a: [a[0],a[1],0], b: [b[0],b[1],0], color: options.contourColor, overlay: true };
  }
}
