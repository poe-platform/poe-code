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

export const geometryParameters: Readonly<Record<string, readonly string[]>> = {
  cube: ["size", "center"], sphere: ["r", "d"], cylinder: ["h", "r1", "r2", "center", "r", "d", "d1", "d2"],
  polyhedron: ["points", "faces", "convexity", "triangles"], square: ["size", "center"], circle: ["r", "d"],
  polygon: ["points", "paths", "convexity"], union: [], group: [], difference: [], intersection: [], hull: [], minkowski: [],
  translate: ["v"], rotate: ["a", "v"], scale: ["v"], resize: ["newsize", "auto"], mirror: ["v"], multmatrix: ["m"],
  color: ["c", "alpha"], offset: ["r", "delta", "chamfer"], projection: ["cut"], render: ["convexity"],
  linear_extrude: ["height", "center", "convexity", "twist", "slices", "scale", "segments", "v"],
  rotate_extrude: ["angle", "convexity", "start"], surface: ["file", "center", "invert", "convexity"],
  import: ["file", "convexity", "layer", "origin", "scale", "center", "dpi", "id"],
  text: ["text", "size", "font", "halign", "valign", "spacing", "direction", "language", "script"],
  fill: []
};
