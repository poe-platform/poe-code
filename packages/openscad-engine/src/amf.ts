import type { GeometryAsset } from "./assets.js";
import type { GeometryBudget } from "./geometry-budget.js";
import type { Mesh, Vec3 } from "./mesh.js";
import { weldMesh } from "./topology.js";
import { parseXml } from "./xml.js";

/** Legacy OpenSCAD AMF semantics: numeric coordinates, all mesh volumes,
 * no material colors or constellation instances. */
export function* importAmf(asset: GeometryAsset, budget: GeometryBudget): Generator<void, Mesh> {
  let bytes = asset.bytes;
  if (asset.archive) {
    const basename = asset.filename.slice(asset.filename.lastIndexOf("/") + 1);
    const selected = asset.archive.get(basename) ?? (asset.archive.size === 1 ? asset.archive.values().next().value : undefined);
    if (!selected) throw new TypeError("AMF archive has no unambiguous model entry");
    bytes = selected;
  }
  const encoding = bytes[0] === 0xff && bytes[1] === 0xfe ? "utf-16le"
    : bytes[0] === 0xfe && bytes[1] === 0xff ? "utf-16be" : "utf-8";
  const document = yield* parseXml(new TextDecoder(encoding).decode(bytes), budget);
  if (document.name !== "amf") throw new TypeError("invalid AMF document");
  const result: Mesh = { dimension: 3, vertices: [], faces: [] };
  for (const object of document.children) {
    if (budget.step()) yield;
    if (object.name !== "object") continue;
    for (const mesh of object.children) {
      if (budget.step()) yield;
      if (mesh.name !== "mesh") continue;
      const offset = result.vertices.length;
      for (const list of mesh.children) {
        if (budget.step()) yield;
        if (list.name !== "vertices") continue;
        for (const vertex of list.children) {
          if (budget.step()) yield;
          if (vertex.name !== "vertex") continue;
          const coordinates = vertex.children.find(child => child.name === "coordinates");
          const point = ["x", "y", "z"].map(axis => {
            const value = coordinates?.children.find(child => child.name === axis)?.text;
            const number = value === undefined ? 0 : Number(value);
            if (!Number.isFinite(number)) throw new TypeError("invalid numeric AMF coordinate");
            return number;
          }) as Vec3;
          budget.allocate(1, 0); result.vertices.push(point);
        }
      }
      const count = result.vertices.length - offset;
      for (const volume of mesh.children) {
        if (budget.step()) yield;
        if (volume.name !== "volume") continue;
        for (const triangle of volume.children) {
          if (budget.step()) yield;
          if (triangle.name !== "triangle") continue;
          const vertices = ["v1", "v2", "v3"].map(name => {
            const value = triangle.children.find(child => child.name === name)?.text;
            const index = value?.trim() ? Number(value) : NaN;
            if (!Number.isSafeInteger(index) || index < 0 || index >= count) throw new TypeError("AMF triangle index out of bounds");
            return offset + index;
          });
          budget.allocate(0, 1); result.faces.push({ vertices });
        }
      }
    }
  }
  return yield* weldMesh(result, budget);
}
