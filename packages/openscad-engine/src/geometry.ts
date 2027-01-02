import { thrownTogether, previewProducts } from "./thrown-together.js";
import { previewScenes, previewKind, type PreviewScene } from "./preview.js";
import { loadAssets, type AssetOptions, type GeometryAsset } from "./assets.js";
import { importMesh } from "./import.js";
import { importSvg } from "./svg.js";
import { importDxf } from "./dxf.js";
import { import3mf } from "./3mf.js";
import { importAmf } from "./amf.js";
import { textRegion } from "./text.js";
import { OpenTypeFont } from "./opentype.js";
import { surfaceMesh } from "./surface.js";
import { booleanMesh, colorSolid, orientSolid, transformSolid } from "./csg.js";
import { GeometryBudget, type GeometryOptions } from "./geometry-budget.js";
import { geometryCache, type CachedGeometry } from "./geometry-cache.js";
import { sinDegrees, cosDegrees, fragments } from "./math.js";
import { booleanRegion, quantizeRegion, regionArea, roundPlanarCoordinate, transformRegion, unionRegions } from "./regions.js";
import { linearExtrude, rotateExtrude } from "./extrude.js";
import { convexHull } from "./hull.js";
import { namedColors } from "./named-colors.js";
import { offsetRegion } from "./offset.js";
import { roofRegion } from "./roof.js";
import { projectMesh } from "./projection.js";
import { minkowski } from "./minkowski.js";
import { finalizeMesh, triangulateFace, weldMesh } from "./topology.js";
import { cube, cylinder, sphere } from "./primitives.js";
import { collapsedVertices, meshBounds, normalize, type Color, type Geometry, type Matrix, type Mesh, type PreviewGeometry, type Region, type Vec2, type Vec3 } from "./mesh.js";
import { legacyImportFormats, type SceneNode } from "./scene.js";
import { formatValue, valueType, type ScadValue } from "./values.js";
import type { Diagnostic } from "./ast.js";

export type { GeometryOptions } from "./geometry-budget.js";
export interface BuildGeometryOptions extends GeometryOptions, AssetOptions {
  preview?: boolean | "throwntogether";
  /** Maximum Boolean operations after preview normalization; solid exports ignore it. */
  csgLimit?: number;
  onDiagnostic?: (diagnostic: Diagnostic) => void;
}
interface BuildContext { cache: WeakMap<SceneNode, Map<number, CachedGeometry>>; display?: boolean; budget: GeometryBudget; assets: Map<SceneNode, GeometryAsset>; fonts: OpenTypeFont[]; onDiagnostic: BuildGeometryOptions["onDiagnostic"] }
export type { Geometry, Mesh, Region, Face, Vec2, Vec3, Color, PreviewLayers, PreviewGeometry } from "./mesh.js";

function number(value: ScadValue, fallback: number): number {
  return value === undefined ? fallback : typeof value === "number" ? value : NaN;
}

function primitiveRadius(node: SceneNode, context: BuildContext, radiusName: string, diameterName: string, fallback: number): number {
  const r = node.parameters[radiusName], d = node.parameters[diameterName];
  if (typeof d === "number") {
    if (typeof r === "number") context.onDiagnostic?.({ severity: "warning", message: `Ignoring radius argument "${radiusName}" as diameter "${diameterName}" is defined too.`, location: node.location });
    return d / 2;
  }
  return typeof r === "number" ? r : fallback;
}

function vector(value: ScadValue, fallback: Vec3, scalar = false): Vec3 {
  if (value === undefined) return fallback;
  if (scalar && typeof value === "number") return [value, value, value];
  if (!Array.isArray(value)) return [NaN, NaN, NaN];
  return [number(value[0], fallback[0]), number(value[1], fallback[1]), number(value[2], fallback[2])];
}

/** Transform vectors accept two or three coordinates. Scale, mirror and
 * axis rotation keep the successfully converted prefix on invalid input. */
function transformVector(value: ScadValue, fallback: Vec3, missingZ: number): Vec3 {
  const result: Vec3 = [...fallback];
  if (!Array.isArray(value) || (value.length !== 2 && value.length !== 3)) return result;
  for (let i = 0; i < value.length; i++) {
    if (typeof value[i] !== "number") return result;
    result[i] = value[i] as number;
  }
  if (value.length === 2) result[2] = missingZ;
  return result;
}

function matrix(node: SceneNode, context: BuildContext): Matrix {
  const p = node.parameters;
  if (node.operation === "translate") {
    const valid = Array.isArray(p.v) && (p.v.length === 2 || p.v.length === 3) && p.v.every(n => typeof n === "number" && Number.isFinite(n));
    if (!valid) context.onDiagnostic?.({ severity: "warning", message: `Unable to convert translate(${formatValue(p.v)}) parameter to a vec3 or vec2 of numbers`, location: node.location });
    return [[1, 0, 0], [0, 1, 0], [0, 0, 1], valid ? vector(p.v, [0, 0, 0]) : [0, 0, 0]];
  }
  if (node.operation === "scale") {
    const v = typeof p.v === "number" ? [p.v, p.v, p.v] as Vec3 : transformVector(p.v, [1, 1, 1], 1);
    return [[v[0], 0, 0], [0, v[1], 0], [0, 0, v[2]], [0, 0, 0]];
  }
  if (node.operation === "mirror") {
    const normal = transformVector(p.v, [1, 0, 0], 0), scale = Math.max(...normal.map(Math.abs)) || 1;
    const [x, y, z] = normal.map(n => n / scale) as Vec3;
    // I - 2nnᵀ/(n·n), without square-root normalization: equal diagonal
    // components then exchange axes exactly and preserve touching faces.
    const factor = 2 / (x * x + y * y + z * z || 1);
    return [[1 - factor * x * x, -factor * x * y, -factor * x * z], [-factor * x * y, 1 - factor * y * y, -factor * y * z], [-factor * x * z, -factor * y * z, 1 - factor * z * z], [0, 0, 0]];
  }
  if (node.operation === "rotate") {
    if (typeof p.a === "number" && !Number.isFinite(p.a) || Array.isArray(p.a) && p.a.some(value => typeof value === "number" && !Number.isFinite(value)))
      context.onDiagnostic?.({ severity: "warning", message: `Problem converting rotate(a=${formatValue(p.a)}) parameter`, location: node.location });
    if (Array.isArray(p.a)) {
      const angles: Vec3 = [0, 0, 0];
      // Each Euler coordinate takes the next numeric value within the
      // first three entries; invalid trailing coordinates default to zero.
      for (let i = 0; i < 3; i++) for (let j = i; j < Math.min(3, p.a.length); j++) {
        if (typeof p.a[j] === "number") { angles[i] = p.a[j] as number; break; }
      }
      const [x, y, z] = angles;
      const sx = sinDegrees(x), sy = sinDegrees(y), sz = sinDegrees(z), cx = cosDegrees(x), cy = cosDegrees(y), cz = cosDegrees(z);
      return [[cy * cz, cy * sz, -sy], [sx * sy * cz - cx * sz, sx * sy * sz + cx * cz, sx * cy], [cx * sy * cz + sx * sz, cx * sy * sz - sx * cz, cx * cy], [0, 0, 0]];
    }
    const [x, y, z] = normalize(transformVector(p.v, [0, 0, 1], 0));
    if (x === 0 && y === 0 && z === 0) return [[1, 0, 0], [0, 1, 0], [0, 0, 1], [0, 0, 0]];
    const angle = typeof p.a === "number" && Number.isFinite(p.a) ? p.a : 0;
    const c = cosDegrees(angle), s = sinDegrees(angle), t = 1 - c;
    return [[t * x * x + c, t * x * y + s * z, t * x * z - s * y], [t * x * y - s * z, t * y * y + c, t * y * z + s * x], [t * x * z + s * y, t * y * z - s * x, t * z * z + c], [0, 0, 0]];
  }
  const result: Matrix = [[1, 0, 0], [0, 1, 0], [0, 0, 1], [0, 0, 0]];
  if (!Array.isArray(p.m)) return result;
  const last = p.m[3], divisor = Array.isArray(last) && typeof last[3] === "number" ? last[3] : 1;
  for (let row = 0; row < 3; row++) for (let column = 0; column < 4; column++) {
    const values = p.m[row], value = Array.isArray(values) ? values[column] : undefined;
    result[column]![row] = (typeof value === "number" ? value : result[column]![row]!) / divisor;
  }
  return result;
}

function matchesDimension(geometry: Geometry, dimension: 2 | 3 | undefined, node: SceneNode, context: BuildContext): boolean {
  if (dimension === undefined || dimension === geometry.dimension) return true;
  context.onDiagnostic?.({ severity: "warning", message: "Mixing 2D and 3D objects is not supported", location: node.location });
  context.onDiagnostic?.({ severity: "warning", message: `Ignoring ${geometry.dimension}D child object for ${dimension}D operation`, location: node.location });
  return false;
}

function* combine(nodes: readonly SceneNode[], operation: "union" | "difference" | "intersection" | "points" | "hull-union", context: BuildContext, depth: number, dimension?: 2 | 3): Generator<void, Geometry | undefined> {
  const { budget } = context;
  const origins = new Map<Geometry, SceneNode>();
  const invalidSolid = (mesh: Mesh): void => context.onDiagnostic?.({ severity: "error", message: "Input mesh is not closed; ignoring invalid solid", location: (origins.get(mesh) ?? nodes[0]!).location });
  if (operation === "union" || operation === "points" || operation === "hull-union") {
    const geometries: Geometry[] = [];
    for (const node of nodes) {
      const geometry = yield* build(node, context, depth, operation !== "union");
      if (!geometry) continue;
      if (dimension !== undefined && geometry.dimension !== dimension) {
        context.onDiagnostic?.({ severity: "warning", message: `Ignoring ${geometry.dimension}D child object for ${dimension}D operation`, location: node.location });
        continue;
      }
      if (!matchesDimension(geometry, geometries[0]?.dimension, node, context)) continue;
      geometries.push(geometry);
      if (context.onDiagnostic) origins.set(geometry, node);
    }
    if (operation === "points" || operation === "hull-union") {
      if (!geometries.length) return undefined;
      if (geometries[0]!.dimension === 2) {
        const contours: Vec2[][] = [];
        for (const geometry of geometries) if (geometry.dimension === 2) for (const contour of geometry.contours) {
          if (budget.step(contour.length)) yield;
          contours.push(contour);
        }
        return { dimension: 2, contours };
      }
      if (geometries.length === 1) return geometries[0];
      const meshes = geometries.filter((geometry): geometry is Mesh => geometry.dimension === 3 && geometry.faces.length > 0
        && (operation !== "hull-union" || !collapsedVertices.has(geometry.vertices)));
      if (meshes.length === 1) return meshes[0];
      const result: Mesh = { dimension: 3, vertices: [], faces: [] };
      if (operation === "hull-union") result.closed = true;
      for (const mesh of meshes) {
        // A union inside a hull still rejects invalid solids. Collecting the
        // accepted vertices avoids clipping overlapping closed solids whose
        // union has exactly the same convex hull.
        const geometry = operation === "hull-union" ? yield* orientSolid(mesh, budget) : mesh;
        if (!geometry) { invalidSolid(mesh); continue; }
        const offset = result.vertices.length;
        budget.allocate(geometry.vertices.length, geometry.faces.length);
        for (const point of geometry.vertices) {
          if (budget.step()) yield;
          result.vertices.push(point);
        }
        for (const face of geometry.faces) {
          if (budget.step(face.vertices.length)) yield;
          result.faces.push({ ...face, vertices: face.vertices.map(index => index + offset) });
        }
      }
      return result;
    }
    if (geometries.every((geometry): geometry is Region => geometry.dimension === 2)) {
      if (geometries.length < 2) return geometries[0];
      const rounded: Region[] = [];
      for (const geometry of geometries) rounded.push(yield* quantizeRegion(geometry, budget));
      return yield* quantizeRegion(yield* unionRegions(rounded, budget), budget, "intersection");
    }
    let level = geometries as Mesh[];
    if (level.length > 2 && level.filter(mesh => mesh.faces.length && !collapsedVertices.has(mesh.vertices)).length > 1) {
      // Convert all operands before reducing a multiway union. Rejected
      // siblings can otherwise leave an unconverted open surface alone.
      const solids: Mesh[] = [];
      for (const mesh of level) {
        if (!mesh.faces.length || collapsedVertices.has(mesh.vertices)) continue;
        const solid = yield* orientSolid(mesh, budget);
        if (solid) solids.push(solid); else invalidSolid(mesh);
      }
      if (!solids.length) return { dimension: 3, vertices: [], faces: [] };
      level = solids;
    }
    while (level.length > 1) {
      const next: Mesh[] = [];
      for (let i = 0; i < level.length; i += 2) {
        const left = level[i]!, right = level[i + 1];
        next.push(right ? yield* booleanMesh("union", left, right, budget, invalidSolid) : left);
      }
      level = next;
    }
    return level[0];
  }
  let result: Geometry | undefined;
  for (const node of nodes) {
    // Disabled/background nodes are absent operands; an evaluated empty
    // group is still an operand, including in the first difference position.
    if (node.modifiers.includes("%") || node.modifiers.includes("*")) continue;
    const geometry = yield* build(node, context, depth);
    if (!geometry) {
      if (operation === "intersection" || !result) return undefined;
      continue;
    }
    if (!matchesDimension(geometry, result?.dimension, node, context)) {
      if (operation === "intersection") result = result?.dimension === 2 ? { dimension: 2, contours: [] } : { dimension: 3, vertices: [], faces: [] };
      continue;
    }
    if (context.onDiagnostic) origins.set(geometry, node);
    if (!result) result = geometry;
    else if (result.dimension === 3 && geometry.dimension === 3) result = yield* booleanMesh(operation, result, geometry, budget, invalidSolid);
    else if (result.dimension === 2 && geometry.dimension === 2)
      result = yield* quantizeRegion(yield* booleanRegion(operation, yield* quantizeRegion(result, budget), yield* quantizeRegion(geometry, budget), budget), budget, "intersection");
    else throw new TypeError("Cannot combine 2D and 3D geometry");
  }
  return result;
}

function* build(node: SceneNode, context: BuildContext, depth: number, hullInput = false): Generator<void, Geometry | undefined> {
  const { budget } = context;
  if (budget.step()) yield;
  if (depth > 512) throw new RangeError("geometry depth limit exceeded");
  const results = context.cache.get(node), mode = (context.display ? 2 : 0) + (hullInput ? 1 : 0);
  const saved = results?.get(mode);
  if (saved) {
    for (const diagnostic of saved.diagnostics) { if (budget.step()) yield; context.onDiagnostic?.(diagnostic); }
    return saved.geometry;
  }
  if (!results) return yield* buildNode(node, context, depth, hullInput);
  budget.allocate(1, 0);
  const diagnostics: Diagnostic[] = [];
  const geometry = yield* buildNode(node, { ...context, onDiagnostic: diagnostic => {
    budget.allocate(1, 0); diagnostics.push(diagnostic); context.onDiagnostic?.(diagnostic);
  } }, depth, hullInput);
  results.set(mode, { geometry, diagnostics });
  return geometry;
}

function* buildNode(node: SceneNode, context: BuildContext, depth: number, hullInput = false): Generator<void, Geometry | undefined> {
  const { budget } = context;
  if (node.modifiers.includes("%") || node.modifiers.includes("*")) return undefined;
  if (context.display && previewKind(node.operation) === "geometry") {
    const geometry = yield* build(node, { ...context, display: false }, depth, hullInput);
    return geometry?.dimension === 2 ? yield* linearExtrude(geometry, 1, [0,0,1], true, 0, 1, [1,1], 0, [0,12,2], budget) : geometry;
  }
  const p = node.parameters;
  const quality: [number, number, number] = [0, 12, 2];
  for (const [index, name] of ["$fn", "$fa", "$fs"].entries()) {
    if (!Object.hasOwn(p, name)) continue;
    const value = p[name]; quality[index] = typeof value === "number" ? value : 0;
  }
  switch (node.operation) {
    case "text": {
      for (const name of ["size", "spacing"]) {
        const value = p[name];
        if (value !== undefined && typeof value !== "number") context.onDiagnostic?.({ severity: "warning", message: `text(..., ${name}=${formatValue(value)}) Invalid type: expected number, found ${valueType(value)}`, location: node.location });
      }
      return yield* textRegion({ text: typeof p.text === "string" ? p.text : "", size: typeof p.size === "number" ? p.size : 10, spacing: typeof p.spacing === "number" ? p.spacing : 1, halign: typeof p.halign === "string" ? p.halign : "", valign: typeof p.valign === "string" ? p.valign : "baseline", direction: typeof p.direction === "string" ? p.direction : "ltr", font: typeof p.font === "string" ? p.font : "Liberation Sans", language: typeof p.language === "string" ? p.language : "en", script: typeof p.script === "string" ? p.script : "", quality }, context.fonts, budget);
    }
    case "import": case "import_stl": case "import_off": case "import_dxf": {
      const asset = context.assets.get(node);
      if (!asset) {
        const filename = typeof p.file === "string" ? p.file.toLowerCase() : "";
        const format = legacyImportFormats.get(node.operation) ?? filename.slice(filename.lastIndexOf(".") + 1);
        return format === "svg" || format === "dxf" ? { dimension: 2, contours: [] } : { dimension: 3, vertices: [], faces: [] };
      }
      const format = asset.format ?? asset.filename.slice(asset.filename.lastIndexOf(".") + 1).toLowerCase();
      if (format === "3mf") return yield* import3mf(asset, budget);
      if (format === "amf") return yield* importAmf(asset, budget);
      if (format === "dxf") return yield* importDxf(asset, p, budget);
      return format === "svg" ? yield* importSvg(asset, p, budget) : yield* importMesh(asset, budget);
    }
    case "surface": {
      const asset = context.assets.get(node);
      return asset ? yield* surfaceMesh(asset, p.center === true, p.invert === true, budget) : { dimension: 3, vertices: [], faces: [] };
    }
    case "square": {
      let x = 1, y = 1;
      if (typeof p.size === "number") x = y = p.size;
      else if (Array.isArray(p.size) && p.size.length === 2 && typeof p.size[0] === "number" && typeof p.size[1] === "number") [x, y] = p.size;
      else if (p.size !== undefined) context.onDiagnostic?.({ severity: "warning", message: `Unable to convert square(size=${formatValue(p.size)}, ...) parameter to a number or a vec2 of numbers`, location: node.location });
      if (![x, y].every(n => Number.isFinite(n) && n > 0)) return { dimension: 2, contours: [] };
      const dx = p.center === true ? -x / 2 : 0, dy = p.center === true ? -y / 2 : 0;
      budget.allocate(4, 0);
      return { dimension: 2, contours: [[[dx, dy], [dx + x, dy], [dx + x, dy + y], [dx, dy + y]]] };
    }
    case "circle": {
      const radius = primitiveRadius(node, context, "r", "d", 1);
      if (!Number.isFinite(radius) || radius <= 0) return { dimension: 2, contours: [] };
      const count = fragments(radius, ...quality), contour: Vec2[] = [];
      budget.allocate(count, 0);
      for (let i = 0; i < count; i++) {
        if (budget.step()) yield;
        contour.push([radius * cosDegrees(i * 360 / count), radius * sinDegrees(i * 360 / count)]);
      }
      return { dimension: 2, contours: [contour] };
    }
    case "polygon": {
      if (!Array.isArray(p.points)) {
        context.onDiagnostic?.({ severity: "warning", message: "Unable to convert polygon points to a vector of coordinates", location: node.location });
        return { dimension: 2, contours: [] };
      }
      const points: Vec2[] = [];
      budget.allocate(p.points.length, 0);
      for (const [index, point] of p.points.entries()) {
        if (budget.step()) yield;
        if (!Array.isArray(point) || point.length !== 2 || !point.every(n => typeof n === "number" && Number.isFinite(n))) {
          context.onDiagnostic?.({ severity: "warning", message: `Unable to convert points[${index}] = ${formatValue(point)} to a vec2 of numbers`, location: node.location });
          points.push([0, 0]);
        } else {
          // Polygon input uses a 2^-27 grid, with ties away from zero.
          // Round before transforms: adjacent extrusions can depend on the
          // small gap this creates. Larger doubles already lie on the grid.
          points.push(point.map(value => roundPlanarCoordinate(value as number)) as Vec2);
        }
      }
      if (p.paths !== undefined && !Array.isArray(p.paths)) {
        context.onDiagnostic?.({ severity: "warning", message: `Unable to convert paths = ${formatValue(p.paths)} to a vector of vector of point indices`, location: node.location });
      }
      const paths = Array.isArray(p.paths) ? p.paths : [];
      const contours: Vec2[][] = [];
      let hasPath = false;
      for (const [pathIndex, path] of paths.entries()) {
        if (budget.step()) yield;
        if (!Array.isArray(path)) {
          context.onDiagnostic?.({ severity: "warning", message: `Unable to convert paths[${pathIndex}] = ${formatValue(path)} to a vector of numbers`, location: node.location });
          continue;
        }
        hasPath = true;
        budget.allocate(path.length, 0);
        const contour: Vec2[] = [];
        for (const [entry, value] of path.entries()) {
          if (budget.step()) yield;
          if (typeof value !== "number") {
            context.onDiagnostic?.({ severity: "warning", message: `Unable to convert paths[${pathIndex}][${entry}] = ${formatValue(value)} to a number`, location: node.location });
            continue;
          }
          const index = Math.trunc(value);
          if (!points[index]) {
            context.onDiagnostic?.({ severity: "warning", message: `Point index ${index} is out of bounds (from paths[${pathIndex}][${entry}])`, location: node.location });
            continue;
          }
          contour.push(points[index]!);
        }
        if (contour.length >= 3) contours.push(contour);
      }
      if (!hasPath) {
        budget.allocate(points.length, 0);
        if (points.length >= 3) contours.push(points);
      }
      return yield* quantizeRegion({ dimension: 2, contours }, budget);
    }
    case "linear_extrude": {
      const child = yield* combine(node.children, "union", context, depth + 1, 2);
      if (child?.dimension !== 2) return undefined;
      const vector: Vec3 = Array.isArray(p.v) && p.v.length === 3 ? transformVector(p.v, [0, 0, 1], 1) : [0, 0, 1];
      const suppliedHeight = p.height ?? p.h;
      const height = typeof suppliedHeight === "number" && Number.isFinite(suppliedHeight) ? suppliedHeight
        : suppliedHeight === undefined && p.v !== undefined ? Math.hypot(...vector) : 100;
      const twist = typeof p.twist === "number" && Number.isFinite(p.twist) ? p.twist : 0;
      const scale: Vec2 = typeof p.scale === "number" && Number.isFinite(p.scale) ? [p.scale, p.scale]
        : Array.isArray(p.scale) && p.scale.length === 2 && p.scale.every(n => typeof n === "number" && Number.isFinite(n)) ? p.scale as Vec2 : [1, 1];
      const slices = typeof p.slices === "number" && Number.isFinite(p.slices) ? Math.max(1, p.slices) : undefined;
      const segments = typeof p.segments === "number" && Number.isFinite(p.segments) ? Math.max(0, p.segments) : undefined;
      const direction = normalize(vector);
      return yield* linearExtrude(child, height, direction, p.center === true, twist, slices, scale, segments, quality, budget);
    }
    case "rotate_extrude": {
      const child = yield* combine(node.children, "union", context, depth + 1, 2);
      if (child?.dimension !== 2) return undefined;
      const angle = typeof p.angle === "number" && Number.isFinite(p.angle) ? p.angle : 360;
      const start = typeof p.start === "number" && Number.isFinite(p.start) ? p.start : typeof p.angle === "number" && Number.isFinite(p.angle) ? 0 : 180;
      if (angle === 0) return { dimension: 3, vertices: [], faces: [] };
      let min = 0, max = 0;
      for (const contour of child.contours) for (const point of contour) {
        if (budget.step()) yield;
        min = Math.min(min, point[0]); max = Math.max(max, point[0]);
      }
      if (min < 0 && max > 0) {
        context.onDiagnostic?.({ severity: "error", message: `Children of rotate_extrude() may not lie across the Y axis (Range of X coords for all children [${min.toFixed(2)} : ${max.toFixed(2)}])`, location: node.location });
        return { dimension: 3, vertices: [], faces: [] };
      }
      return yield* rotateExtrude(child, angle, start, Math.max(1, Math.ceil(fragments(Math.max(-min, max), ...quality) * Math.min(360, Math.abs(angle)) / 360)), budget);
    }
    case "polyhedron": {
      const mesh: Mesh = { dimension: 3, vertices: [], faces: [] };
      if (!Array.isArray(p.points)) {
        context.onDiagnostic?.({ severity: "warning", message: "Unable to convert polyhedron points to a vector of coordinates", location: node.location });
        return mesh;
      }
      budget.allocate(p.points.length, 0);
      for (const [index, point] of p.points.entries()) {
        if (budget.step()) yield;
        if (!Array.isArray(point) || (point.length !== 2 && point.length !== 3) || !point.every(n => typeof n === "number" && Number.isFinite(n))) {
          context.onDiagnostic?.({ severity: "warning", message: `Unable to convert points[${index}] = ${formatValue(point)} to a vec3 of numbers`, location: node.location });
          mesh.vertices.push([0, 0, 0]);
        } else mesh.vertices.push([point[0] as number, point[1] as number, (point[2] as number | undefined) ?? 0]);
      }
      const faces = p.faces ?? p.triangles;
      if (!Array.isArray(faces)) {
        context.onDiagnostic?.({ severity: "warning", message: "Unable to convert polyhedron faces to a vector of vector of point indices", location: node.location });
        return { dimension: 3, vertices: [], faces: [] };
      }
      for (const [faceIndex, face] of faces.entries()) {
        if (budget.step()) yield;
        if (!Array.isArray(face)) {
          context.onDiagnostic?.({ severity: "warning", message: `Unable to convert faces[${faceIndex}] = ${formatValue(face)} to a vector of numbers`, location: node.location });
          continue;
        }
        budget.allocate(face.length, 0);
        const vertices: number[] = [];
        for (const [entry, value] of face.entries()) {
          if (budget.step()) yield;
          if (typeof value !== "number") {
            context.onDiagnostic?.({ severity: "warning", message: `Unable to convert faces[${faceIndex}][${entry}] = ${formatValue(value)} to a number`, location: node.location });
            continue;
          }
          const index = Math.trunc(value);
          if (!mesh.vertices[index]) {
            context.onDiagnostic?.({ severity: "warning", message: `Point index ${index} is out of bounds (from faces[${faceIndex}][${entry}])`, location: node.location });
            continue;
          }
          vertices.push(index);
        }
        if (vertices.length < 3) continue;
        // Hulls consume the referenced points, even when the face itself
        // cannot be triangulated. Other operations still validate its surface.
        if (hullInput) { budget.allocate(0, 1); mesh.faces.push({ vertices }); continue; }
        const triangles = yield* triangulateFace(mesh, { vertices: [vertices[0]!, ...vertices.slice(1).reverse()] }, budget);
        for (const triangle of triangles) mesh.faces.push(triangle);
      }
      if (hullInput) {
        const used = new Map<number, number>(), vertices: Vec3[] = [];
        for (const face of mesh.faces) for (const index of face.vertices) {
          if (budget.step()) yield;
          if (!used.has(index)) { used.set(index, vertices.length); budget.allocate(1, 0); vertices.push(mesh.vertices[index]!); }
        }
        for (const face of mesh.faces) {
          if (budget.step(face.vertices.length)) yield;
          face.vertices = face.vertices.map(index => used.get(index)!);
        }
        return { ...mesh, vertices };
      }
      return yield* weldMesh(mesh, budget);
    }
    case "hull": {
      const points = yield* combine(node.children, "points", context, depth + 1);
      return points ? yield* convexHull([points], budget) : undefined;
    }
    case "minkowski": {
      let result: Geometry | undefined;
      let count = 0;
      let mixed = false;
      for (const child of node.children) {
        const geometry = yield* build(child, context, depth + 1);
        if (!geometry) continue;
        if (matchesDimension(geometry, result?.dimension, child, context)) {
          count++;
          result = result ? yield* minkowski(result, geometry, budget) : geometry;
        } else mixed = true;
      }
      return mixed && result?.dimension === 2 && count < 2 ? { dimension: 2, contours: [] } : result;
    }
    case "color": {
      const child = yield* combine(node.children, hullInput ? "hull-union" : "union", context, depth + 1);
      if (!child) return undefined;
      let color: Color | undefined;
      if (Array.isArray(p.c) && p.c.length >= 3 && p.c.every(n => typeof n === "number" && Number.isFinite(n)))
        color = [p.c[0] as number, p.c[1] as number, p.c[2] as number, number(p.alpha, number(p.c[3], 1))];
      if (typeof p.c === "string") {
        const name = p.c.toLowerCase();
        let hex = Object.hasOwn(namedColors, name) ? namedColors[name]! : name === "transparent" ? "#00000000" : name;
        if (hex.startsWith("#") && [4, 5, 7, 9].includes(hex.length)
          && [...hex.slice(1)].every(character => "0123456789abcdef".includes(character))) {
          if (hex.length < 6) hex = "#" + [...hex.slice(1)].map(character => character + character).join("");
          color = [parseInt(hex.slice(1, 3), 16) / 255, parseInt(hex.slice(3, 5), 16) / 255,
            parseInt(hex.slice(5, 7), 16) / 255, number(p.alpha, hex.length === 9 ? parseInt(hex.slice(7, 9), 16) / 255 : 1)];
        } else context.onDiagnostic?.({ severity: "warning", message: `Unable to parse color ${formatValue(p.c)}`, location: node.location });
      }
      if (!color) return child;
      if (child.dimension === 2) return { ...child, color: child.color ?? color };
      return yield* colorSolid(child, color, budget);
    }
    case "fill": {
      const child = yield* combine(node.children, "union", context, depth + 1);
      if (!child || child.dimension === 3) return child;
      // Normalize winding after reflections, then union the outer contours.
      // Nested islands must disappear with the hole that contained them.
      const normalized = yield* quantizeRegion(child, budget);
      const regions: Region[] = [];
      for (const contour of normalized.contours) {
        if (budget.step(contour.length)) yield;
        if (regionArea(contour) > 0) regions.push({ ...child, contours: [contour] });
      }
      return yield* unionRegions(regions, budget);
    }
    case "roof": {
      const child = yield* combine(node.children, "union", context, depth + 1, 2);
      if (child?.dimension !== 2) return undefined;
      if (p.method !== undefined && p.method !== "straight" && p.method !== "voronoi")
        context.onDiagnostic?.({ severity: "warning", message: `Unknown roof method '${formatValue(p.method, false)}'. Using 'voronoi'.`, location: node.location });
      return yield* roofRegion(child, p.method === "straight" ? "straight" : "voronoi", quality, budget);
    }
    case "offset": {
      const child = yield* combine(node.children, "union", context, depth + 1, 2);
      if (child?.dimension !== 2) return undefined;
      return yield* offsetRegion(child, p.r === undefined ? number(p.delta, 1) : number(p.r, 1), p.r !== undefined || p.delta === undefined, p.chamfer === true, quality, budget);
    }
    case "projection": {
      const child = yield* combine(node.children, "union", context, depth + 1, 3);
      if (child?.dimension !== 3) return undefined;
      return yield* quantizeRegion(yield* projectMesh(child, p.cut === true, budget), budget);
    }
    case "resize": {
      const child = yield* combine(node.children, hullInput ? "hull-union" : "union", context, depth + 1);
      if (!child) return undefined;
      const bounds = child.dimension === 3 ? meshBounds(child) : { min: [Infinity, Infinity, 0], max: [-Infinity, -Infinity, 0] };
      if (child.dimension === 2) for (const contour of child.contours) for (const point of contour) {
        if (budget.step()) yield;
        for (const axis of [0, 1] as const) { bounds.min[axis] = Math.min(bounds.min[axis]!, point[axis]); bounds.max[axis] = Math.max(bounds.max[axis]!, point[axis]); }
      }
      const size = vector(p.newsize, [0, 0, 0]);
      const factors: Vec3 = [1, 1, 1]; let automatic = 1;
      for (const axis of [0, 1, 2] as const) if (size[axis] > 0 && bounds.max[axis]! > bounds.min[axis]!) factors[axis] = size[axis] / (bounds.max[axis]! - bounds.min[axis]!);
      const first = size.findIndex(n => n > 0); if (first >= 0) automatic = factors[first]!;
      for (const axis of [0, 1, 2] as const) if (size[axis] === 0 && (p.auto === true || Array.isArray(p.auto) && p.auto[axis] === true)) factors[axis] = automatic;
      const transform: Matrix = [[factors[0], 0, 0], [0, factors[1], 0], [0, 0, factors[2]], [0, 0, 0]];
      return child.dimension === 2 ? yield* transformRegion(child, transform, budget) : yield* transformSolid(child, transform, budget);
    }
    case "cube": {
      const size: Vec3 = [1, 1, 1];
      let valid = p.size === undefined;
      if (typeof p.size === "number") { size.fill(p.size); valid = true; }
      else if (Array.isArray(p.size) && p.size.length === 3) {
        valid = true;
        // Native vec3 conversion keeps the numeric prefix when a later
        // component is invalid; wrong-length vectors keep all defaults.
        for (const axis of [0, 1, 2] as const) {
          const value = p.size[axis];
          if (typeof value !== "number") { valid = false; break; }
          size[axis] = value;
        }
      }
      if (!valid) context.onDiagnostic?.({ severity: "warning", message: `Unable to convert cube(size=${formatValue(p.size)}, ...) parameter to a number or a vec3 of numbers`, location: node.location });
      return cube(size, p.center === true, budget);
    }
    case "sphere": return yield* sphere(primitiveRadius(node, context, "r", "d", 1), quality, budget, p.style === "octa" ? "octa" : "orig");
    case "cylinder": {
      const common = primitiveRadius(node, context, "r", "d", 1);
      const bottom = primitiveRadius(node, context, "r1", "d1", common);
      const top = primitiveRadius(node, context, "r2", "d2", common);
      const commonName = typeof p.d === "number" ? "d" : typeof p.r === "number" ? "r" : undefined;
      const separateName = ["d1", "r1", "d2", "r2"].find(name => typeof p[name] === "number");
      if (commonName && separateName) context.onDiagnostic?.({ severity: "warning", message: `Cylinder arguments ambiguous: both "${commonName}" and "${separateName}" specified`, location: node.location });
      return yield* cylinder(typeof p.h === "number" ? p.h : 1, bottom, top, p.center === true, quality, budget);
    }
    case "difference": case "intersection": return yield* combine(node.children, node.operation, context, depth + 1);
    case "union": case "render": case "group": return yield* combine(node.children, hullInput ? "hull-union" : "union", context, depth + 1);
    case "translate": case "rotate": case "scale": case "mirror": case "multmatrix": {
      const child = yield* combine(node.children, hullInput ? "hull-union" : "union", context, depth + 1);
      if (!child) return undefined;
      const transform = matrix(node, context);
      if (!transform.every(column => column.every(Number.isFinite))) {
        context.onDiagnostic?.({ severity: "warning", message: "Transformation matrix contains Not-a-Number and/or Infinity - removing object.", location: node.location });
        return undefined;
      }
      return child.dimension === 2 ? yield* transformRegion(child, transform, budget) : yield* transformSolid(child, transform, budget);
    }
    default: throw new Error(`Geometry operation '${node.operation}' is not implemented`);
  }
}

export function buildGeometry(scene: readonly SceneNode[], options: BuildGeometryOptions & { preview: "throwntogether" }): Promise<PreviewGeometry | undefined>;
export function buildGeometry(scene: readonly SceneNode[], options?: BuildGeometryOptions & { preview?: boolean }): Promise<Geometry | undefined>;
export function buildGeometry(scene: readonly SceneNode[], options: BuildGeometryOptions): Promise<Geometry | PreviewGeometry | undefined>;
export async function buildGeometry(scene: readonly SceneNode[], options: BuildGeometryOptions = {}): Promise<Geometry | PreviewGeometry | undefined> {
  const budget = new GeometryBudget(options);
  if (options.csgLimit !== undefined && (!Number.isSafeInteger(options.csgLimit) || options.csgLimit < 0)) throw new RangeError("csgLimit must be a nonnegative safe integer");
  if (options.preview !== undefined && options.preview !== "throwntogether" && typeof options.preview !== "boolean") throw new TypeError('preview must be a boolean or "throwntogether"');
  const pending = [...scene].reverse();
  while (pending.length) {
    if (budget.step()) await new Promise<void>(resolve => setTimeout(resolve, 0));
    const node = pending.pop()!;
    if (node.modifiers.includes("*")) continue;
    if (node.modifiers.includes("!")) { scene = [node]; break; }
    for (let i = node.children.length - 1; i >= 0; i--) pending.push(node.children[i]!);
  }
  const preview: PreviewScene[] = [];
  if (options.preview) for (const selected of previewScenes(scene, budget)) {
    if (selected) preview.push(selected);
    else await new Promise<void>(resolve => setTimeout(resolve, 0));
  }
  const assets = await loadAssets([...scene, ...preview.map(layer => layer.node)], options, budget, options.onDiagnostic);
  const fonts: OpenTypeFont[] = [];
  for (const bytes of options.fonts?.values() ?? []) {
    if (budget.step(bytes.length)) await new Promise<void>(resolve => setTimeout(resolve, 0));
    fonts.push(new OpenTypeFont(bytes));
  }
  const execution = (function* (): Generator<void, Geometry | PreviewGeometry | undefined> {
    const cache = yield* geometryCache([...scene, ...preview.map(layer => layer.node)], budget);
    const context = { budget, assets, fonts, cache, onDiagnostic: options.onDiagnostic };
    function* operand(node: SceneNode, source = node, onDiagnostic = context.onDiagnostic): Generator<void, { dimension: 2 | 3; mesh: Mesh } | undefined> {
      // Normal preview checks precede solid construction. Retain the expensive
      // geometry-producing leaf so the second pass reuses its geometry.
      if (options.preview === true && options.csgLimit !== undefined && !cache.has(source)) {
        budget.allocate(1, 0); cache.set(source, new Map());
      }
      const geometry = yield* build(node, { ...context, onDiagnostic }, 0);
      if (!geometry) return undefined;
      const display = geometry.dimension === 3 ? geometry : yield* build(node, { ...context, display: true, onDiagnostic: undefined }, 0);
      if (display?.dimension !== 3) return undefined;
      return { dimension: geometry.dimension, mesh: yield* finalizeMesh(display, budget) };
    }
    if (options.preview === "throwntogether") {
      const normalized = yield* previewProducts(scene, budget, operand, options.onDiagnostic, options.csgLimit);
      const main = yield* thrownTogether(normalized.products, budget);
      const backgrounds: Geometry[] = [], highlights: Geometry[] = main.highlights.faces.length ? [main.highlights] : [];
      let dimension = normalized.dimension;
      for (const layer of preview) {
        if (!layer.background) continue;
        const normalized = yield* previewProducts([layer.node], budget, operand, options.onDiagnostic, options.csgLimit);
        const display = yield* thrownTogether(normalized.products, budget);
        dimension ??= normalized.dimension;
        if (display.mesh.faces.length) backgrounds.push(display.mesh);
        if (display.highlights.faces.length) highlights.push(display.highlights);
      }
      return { dimension: dimension ?? 3, preview: { mesh: main.mesh, thrownTogether: true, backgrounds, highlights } };
    }
    function* checkPreviewLimit(nodes: readonly SceneNode[], reportGeometryDiagnostics: boolean): Generator<void, boolean> {
      if (options.csgLimit === undefined) return false;
      const geometryDiagnostics: Diagnostic[] = [], normalizationDiagnostics: Diagnostic[] = [];
      const geometryDiagnostic = (diagnostic: Diagnostic): void => {
        budget.allocate(1, 0); geometryDiagnostics.push(diagnostic);
      };
      const result = yield* previewProducts(nodes, budget, (node, source) => operand(node, source, geometryDiagnostic), geometryDiagnostic,
        options.csgLimit, diagnostic => { budget.allocate(1, 0); normalizationDiagnostics.push(diagnostic); });
      // Successful solid construction reports its own geometry diagnostics.
      // Failed normalization still reports the operand warnings that preceded it.
      if (result.limited && reportGeometryDiagnostics) for (const diagnostic of geometryDiagnostics) {
        if (budget.step()) yield;
        options.onDiagnostic?.(diagnostic);
      }
      for (const diagnostic of normalizationDiagnostics) {
        if (budget.step()) yield;
        options.onDiagnostic?.(diagnostic);
      }
      return result.limited;
    }
    const limited = options.preview && (yield* checkPreviewLimit(scene, true));
    let result = limited ? undefined : yield* combine(scene, "union", context, 0);
    if (result?.dimension === 3) result = yield* finalizeMesh(result, budget);
    const backgrounds: Geometry[] = [], highlights: Geometry[] = [];
    const displayContext = { ...context, display: true, onDiagnostic: undefined };
    let dimension = result?.dimension;
    let display: Geometry | undefined;
    if (options.preview && result?.dimension === 2) {
      display = yield* combine(scene, "union", displayContext, 0);
      if (display?.dimension === 3) display = yield* finalizeMesh(display, budget);
    }
    for (const layer of preview) {
      if (yield* checkPreviewLimit([layer.node], layer.background)) continue;
      let geometry = yield* build(layer.node, layer.background ? context : { ...context, onDiagnostic: undefined }, 0);
      if (!geometry) continue;
      dimension ??= geometry.dimension;
      if (geometry.dimension === 2) geometry = yield* build(layer.node, displayContext, 0);
      if (!geometry) continue;
      if (geometry.dimension === 3) geometry = yield* finalizeMesh(geometry, budget);
      if (layer.background) backgrounds.push(geometry);
      if (layer.highlight) highlights.push(geometry);
    }
    if (options.preview && (result || backgrounds.length || highlights.length)) {
      result ??= dimension === 3 ? { dimension: 3, vertices: [], faces: [] } : { dimension: 2, contours: [] };
      result = { ...result, preview: { backgrounds, highlights, ...(display?.dimension === 3 ? { mesh: display } : {}) } };
    }
    return result;
  })();
  try {
    for (;;) {
      options.signal?.throwIfAborted();
      const step = execution.next();
      if (step.done) { options.signal?.throwIfAborted(); return step.value; }
      await new Promise<void>(resolve => setTimeout(resolve, 0));
    }
  } finally { execution.return(undefined); }
}
