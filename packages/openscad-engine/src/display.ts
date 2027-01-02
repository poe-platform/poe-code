import type { GeometryBudget } from "./geometry-budget.js";
import { meshBounds, type Geometry, type Mesh, type PreviewGeometry, type Vec3 } from "./mesh.js";
import { linearExtrude } from "./extrude.js";
import { triangulateRegion } from "./triangulate.js";

export interface DisplayMesh { mesh: Mesh; kind: "main" | "background" | "highlight" }

export function* displayMeshes(geometry: Geometry | PreviewGeometry, budget: GeometryBudget): Generator<void, DisplayMesh[]> {
  const meshes = new Map<Geometry, Mesh>(), result: DisplayMesh[] = [];
  const layers: [Geometry, DisplayMesh["kind"]][] = [["vertices" in geometry || "contours" in geometry ? geometry.preview?.mesh ?? geometry : geometry.preview.mesh, "main"],
    ...(geometry.preview?.backgrounds ?? []).map(layer => [layer, "background"] as [Geometry, "background"]),
    ...(geometry.preview?.highlights ?? []).map(layer => [layer, "highlight"] as [Geometry, "highlight"])];
  for (const [layer, kind] of layers) {
    if (budget.step()) yield;
    let mesh = meshes.get(layer);
    if (!mesh) {
      mesh = layer.dimension === 3 ? layer : geometry.preview
        ? yield* linearExtrude(layer, 1, [0,0,1], true, 0, 1, [1,1], 0, [0,12,2], budget)
        : yield* triangulateRegion(layer, budget);
      meshes.set(layer, mesh);
    }
    result.push({ mesh, kind });
  }
  return result;
}

export function displayBounds(models: readonly DisplayMesh[]): { min: Vec3; max: Vec3 } {
  const bounds = { min: [Infinity, Infinity, Infinity] as Vec3, max: [-Infinity, -Infinity, -Infinity] as Vec3 };
  for (const { mesh } of models) {
    const next = meshBounds(mesh);
    for (const axis of [0,1,2]) { bounds.min[axis] = Math.min(bounds.min[axis]!, next.min[axis]!); bounds.max[axis] = Math.max(bounds.max[axis]!, next.max[axis]!); }
  }
  return bounds;
}
