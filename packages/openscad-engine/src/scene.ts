import type { SourceLocation } from "./ast.js";
import type { ScadValue } from "./values.js";

/** Parameters evaluated by the SCAD language; geometry validates their shapes. */
export interface SceneNode {
  operation: string;
  parameters: Readonly<Record<string, ScadValue>>;
  children: SceneNode[];
  modifiers: string[];
  location: SourceLocation;
}

export const legacyImportFormats: ReadonlyMap<string, string> = new Map([["import_stl", "stl"], ["import_off", "off"], ["import_dxf", "dxf"]]);
const importParameters = ["file", "layer", "convexity", "origin", "scale", "width", "height", "filename", "layername", "center", "dpi", "id"];

export const geometryParameters: Readonly<Record<string, readonly string[]>> = {
  cube: ["size", "center"], sphere: ["r", "d", "style"], cylinder: ["h", "r1", "r2", "center", "r", "d", "d1", "d2"],
  polyhedron: ["points", "faces", "convexity", "triangles"], square: ["size", "center"], circle: ["r", "d"],
  polygon: ["points", "paths", "convexity"], union: [], group: [], difference: [], intersection: [], hull: [], minkowski: ["convexity"],
  translate: ["v"], rotate: ["a", "v"], scale: ["v"], resize: ["newsize", "auto"], mirror: ["v"], multmatrix: ["m"],
  color: ["c", "alpha"], offset: ["r", "delta", "chamfer"], projection: ["cut"], render: ["convexity"],
  linear_extrude: ["height", "v", "scale", "center", "twist", "slices", "segments", "convexity", "h", "file", "layer", "origin"],
  rotate_extrude: ["angle", "start", "convexity", "file", "layer", "origin", "scale"], surface: ["file", "center", "invert", "convexity"],
  import: importParameters,
  ...Object.fromEntries([...legacyImportFormats.keys()].map(name => [name, importParameters])),
  text: ["text", "size", "font", "direction", "language", "script", "halign", "valign", "spacing"],
  fill: [], roof: ["method", "convexity"]
};
