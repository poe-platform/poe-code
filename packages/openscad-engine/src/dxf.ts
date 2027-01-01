import type { GeometryAsset } from "./assets.js";
import type { GeometryBudget } from "./geometry-budget.js";
import { cosDegrees, sinDegrees, fragments } from "./math.js";
import type { Region, Vec2 } from "./mesh.js";
import { booleanRegion } from "./regions.js";
import type { ScadValue } from "./values.js";
import type { Builtin } from "./builtins.js";
import type { SourceLocation } from "./ast.js";
import type { LoadedSources } from "./sources.js";
import { resolvePath } from "./files.js";

interface Entity { type: string; groups: [number, string][] }
interface Path { points: Vec2[]; closed: boolean }
type Transform = [number, number, number, number, number, number];

function field(entity: Entity, code: number): string | undefined {
  return entity.groups.find(group => group[0] === code)?.[1];
}

function numeric(entity: Entity, code: number, fallback = 0): number {
  const value = field(entity, code), result = value === undefined ? fallback : Number(value);
  if (!Number.isFinite(result) || value === "") throw new TypeError("Invalid numeric DXF data");
  return result;
}

function validNumbers(entity: Entity): boolean {
  return entity.groups.every(([code, value]) => !(code >= 10 && code <= 59 || code >= 70 && code <= 99 || code >= 210 && code <= 239)
    || value !== "" && Number.isFinite(Number(value)));
}

function* entities(source: string, budget: Pick<GeometryBudget, "step" | "allocate">): Generator<void, Entity[]> {
  if (budget.step(source.length)) yield;
  if (source.startsWith("AutoCAD Binary DXF")) throw new TypeError("Binary DXF is not supported");
  const result: Entity[] = [];
  let position = 0, current: Entity | undefined;
  const line = (): string => {
    const end = source.indexOf("\n", position), next = end < 0 ? source.length : end;
    const value = source.slice(position, next).trim(); position = end < 0 ? source.length : end + 1;
    return value;
  };
  while (position < source.length) {
    if (budget.step()) yield;
    const codeText = line();
    if (!codeText && position === source.length) break;
    const code = Number(codeText);
    if (!codeText || !Number.isInteger(code) || code < 0 || code > 1071 || position >= source.length) throw new TypeError("Invalid DXF group pair");
    const value = line();
    if (code === 0) { budget.allocate(1, 0); current = { type: value.toUpperCase(), groups: [] }; result.push(current); }
    else if (current) { budget.allocate(1, 0); current.groups.push([code, value]); }
  }
  return result;
}

/** Measurements share the drawing parser and the source loader's read limits. */
export function dxfBuiltins(readFile: LoadedSources["readFile"], location: () => SourceLocation, step: (cost?: number) => boolean): Readonly<Record<string, Builtin>> {
  const cache = new Map<string, Entity[]>();
  return Object.fromEntries(["dxf_dim", "dxf_cross"].map(operation => [operation, {
    parameters: operation === "dxf_dim" ? ["file", "layer", "origin", "scale", "name"] : ["file", "layer", "origin", "scale"],
    *evaluate([file, layer, origin, scale, name], allocate, warn): Generator<void | Promise<void>, ScadValue> {
      if (typeof file !== "string" || !file) { warn(`${operation}() requires a filename`); return undefined; }
      const site = location(), slash = site.file.lastIndexOf("/");
      const path = resolvePath(slash < 0 ? "." : site.file.slice(0, slash) || "/", file);
      const budget = { step, allocate: (vertices: number, faces: number): void => allocate(vertices + faces) };
      let records = cache.get(path);
      if (!records) {
        let bytes: Uint8Array | undefined;
        yield readFile(path, site).then(value => { bytes = value; });
        if (!bytes) { warn(`Can't open DXF file '${file}'`); return undefined; }
        records = yield* entities(new TextDecoder().decode(bytes), budget);
        cache.set(path, records);
      }
      const offset: Vec2 = Array.isArray(origin) && origin.length === 2 && origin.every(n => typeof n === "number" && Number.isFinite(n)) ? origin as Vec2 : [0, 0];
      const factor = typeof scale === "number" && Number.isFinite(scale) ? scale : 1;
      const point = (entity: Entity, code: number): Vec2 => [(numeric(entity, code) - offset[0]) * factor, (numeric(entity, code + 10) - offset[1]) * factor];
      const lines: [Vec2, Vec2][] = [];
      let section = "";
      for (const entity of records) {
        if (step(entity.groups.length + 1)) yield;
        if (entity.type === "SECTION") section = field(entity, 2) ?? "";
        if (entity.type === "ENDSEC") section = "";
        if (section !== "ENTITIES" || typeof layer === "string" && layer !== "" && field(entity, 8) !== layer) continue;
        if (operation === "dxf_dim" && entity.type === "DIMENSION" && (typeof name !== "string" || name === "" || field(entity, 1) === name)) {
          allocate(8);
          const type = numeric(entity, 70), a = point(entity, 13), b = point(entity, 14);
          switch (type & 7) {
            case 0: { const angle = numeric(entity, 50); return Math.abs((b[0] - a[0]) * cosDegrees(angle) + (b[1] - a[1]) * sinDegrees(angle)); }
            case 1: return Math.hypot(b[0] - a[0], b[1] - a[1]);
            case 2: {
              allocate(4);
              const c = point(entity, 10), d = point(entity, 15);
              return Math.abs(Math.atan2(a[1] - b[1], a[0] - b[0]) - Math.atan2(d[1] - c[1], d[0] - c[0])) * 180 / Math.PI;
            }
            case 3: case 4: { allocate(4); const c = point(entity, 10), d = point(entity, 15); return Math.hypot(c[0] - d[0], c[1] - d[1]); }
            case 6: return a[type & 64 ? 0 : 1];
          }
        }
        if (operation === "dxf_cross" && entity.type === "LINE") {
          allocate(6); lines.push([point(entity, 10), point(entity, 11)]);
          if (lines.length === 2) {
            const [[a, b], [c, d]] = lines as [[Vec2, Vec2], [Vec2, Vec2]];
            const u: Vec2 = [b[0] - a[0], b[1] - a[1]], v: Vec2 = [d[0] - c[0], d[1] - c[1]];
            const determinant = u[0] * v[1] - u[1] * v[0];
            if (!determinant) break;
            const t = ((c[0] - a[0]) * v[1] - (c[1] - a[1]) * v[0]) / determinant;
            allocate(2); return [a[0] + u[0] * t, a[1] + u[1] * t];
          }
        }
      }
      warn(operation === "dxf_dim" ? `Can't find dimension '${typeof name === "string" ? name : ""}' in DXF file '${file}'` : `Can't find cross in DXF file '${file}'`);
      return undefined;
    }
  } satisfies Builtin]));
}

/** Separate only across empty bounding-box gaps. Nested and intersecting paths
 * stay in the same even-odd arrangement, regardless of their winding. */
function* normalizeContours(contours: Vec2[][], budget: GeometryBudget): Generator<void, Region> {
  const min: Vec2 = [Infinity, Infinity], max: Vec2 = [-Infinity, -Infinity];
  const items: { contour: Vec2[]; min: Vec2; max: Vec2 }[] = [];
  budget.allocate(contours.length * 2, 0);
  for (const contour of contours) {
    const low: Vec2 = [Infinity, Infinity], high: Vec2 = [-Infinity, -Infinity];
    for (const point of contour) {
      if (budget.step()) yield;
      if (!point.every(Number.isFinite)) throw new TypeError("polygon points must be finite");
      for (const axis of [0,1] as const) {
        low[axis] = Math.min(low[axis], point[axis]); high[axis] = Math.max(high[axis], point[axis]);
        min[axis] = Math.min(min[axis], point[axis]); max[axis] = Math.max(max[axis], point[axis]);
      }
    }
    items.push({ contour, min: low, max: high });
  }
  // Keep paths within the original arrangement's tolerance together.
  const epsilon = Math.max((max[0]-min[0])*1e-10, (max[1]-min[1])*1e-10,
    ...min.map(n => Math.abs(n)*Number.EPSILON*16), ...max.map(n => Math.abs(n)*Number.EPSILON*16));
  const pending = [items], result: Region = { dimension: 2, contours: [] };
  while (pending.length) {
    const group = pending.pop()!;
    let split = false;
    if (group.length > 1) for (const axis of [0,1] as const) {
      if (budget.step(group.length * Math.ceil(Math.log2(group.length + 1)))) yield;
      group.sort((a,b) => a.min[axis]-b.min[axis]);
      let start = 0, end = -Infinity;
      for (let i = 0; i < group.length; i++) {
        if (budget.step()) yield;
        const item = group[i]!;
        if (item.min[axis] - end > epsilon && i > start) {
          budget.allocate(i - start, 0);
          pending.push(group.slice(start, i)); start = i; split = true;
        }
        end = Math.max(end, item.max[axis]);
      }
      if (split) {
        budget.allocate(group.length - start, 0);
        pending.push(group.slice(start)); break;
      }
    }
    if (split) continue;
    const normalized = yield* booleanRegion("union", { dimension: 2, contours: group.map(item => item.contour) }, { dimension: 2, contours: [] }, budget);
    for (const contour of normalized.contours) {
      if (budget.step()) yield;
      result.contours.push(contour);
    }
  }
  return result;
}

export function* importDxf(asset: GeometryAsset, parameters: Readonly<Record<string, ScadValue>>, budget: GeometryBudget): Generator<void, Region> {
  const origin = Array.isArray(parameters.origin) ? parameters.origin : [0,0], suppliedScale = parameters.scale ?? 1;
  if (typeof suppliedScale !== "number" || !Number.isFinite(suppliedScale) || !origin.slice(0,2).every(n => typeof n === "number" && Number.isFinite(n))) throw new TypeError("DXF origin and scale must be finite");
  const scale = suppliedScale > 0 ? suppliedScale : 1;
  const records = yield* entities(new TextDecoder().decode(asset.bytes), budget);
  const blocks = new Map<string, { base: Vec2; entities: Entity[] }>(), drawing: Entity[] = [];
  let section = "", block: { base: Vec2; entities: Entity[] } | undefined;
  for (const entity of records) {
    if (budget.step()) yield;
    if (entity.type === "SECTION") section = field(entity, 2) ?? "";
    else if (entity.type === "ENDSEC") { section = ""; block = undefined; }
    else if (section === "BLOCKS") {
      if (entity.type === "BLOCK") { block = { base: [numeric(entity, 10), numeric(entity, 20)], entities: [] }; blocks.set(field(entity, 2) ?? "", block); }
      else if (entity.type === "ENDBLK") block = undefined;
      else block?.entities.push(entity);
    } else if (section === "ENTITIES") drawing.push(entity);
  }
  const quality = [parameters.$fn ?? 0, parameters.$fa ?? 12, parameters.$fs ?? 2].map(value => {
    if (typeof value !== "number" || !Number.isFinite(value)) throw new TypeError("DXF tessellation parameters must be finite");
    return value;
  });
  const paths: Path[] = [], active = new Set<string>();
  function* curve(center: Vec2, major: Vec2, ratio: number, start: number, sweep: number): Generator<void, Vec2[]> {
    const radius = Math.hypot(...major) * Math.max(1, Math.abs(ratio)) * scale;
    const count = Math.max(1, Math.ceil(fragments(radius, quality[0]!, quality[1]!, quality[2]!) * Math.abs(sweep) / 360));
    budget.allocate(count + 1, 0);
    const points: Vec2[] = [];
    for (let i = 0; i <= count; i++) {
      if (budget.step()) yield;
      const angle = start + sweep * i / count, c = cosDegrees(angle), s = sinDegrees(angle);
      points.push([center[0] + major[0] * c - major[1] * ratio * s, center[1] + major[1] * c + major[0] * ratio * s]);
    }
    return points;
  }
  function* visit(items: Entity[], transform: Transform, inheritedLayer: string): Generator<void> {
    for (let i = 0; i < items.length; i++) {
      if (budget.step()) yield;
      const entity = items[i]!, layer = field(entity, 8) ?? "0";
      if (!validNumbers(entity)) continue;
      const effectiveLayer = layer === "0" ? inheritedLayer : layer;
      if (entity.type === "INSERT") {
        const name = field(entity, 2) ?? "", block = blocks.get(name);
        if (!block) continue;
        if (active.has(name) || active.size >= 64) throw new RangeError("Recursive DXF block reference");
        active.add(name);
        const angle = numeric(entity, 50), c = cosDegrees(angle), s = sinDegrees(angle), sx = numeric(entity, 41, 1), sy = numeric(entity, 42, 1);
        const columns = Math.max(1, Math.trunc(numeric(entity, 70, 1))), rows = Math.max(1, Math.trunc(numeric(entity, 71, 1)));
        for (let row = 0; row < rows; row++) for (let column = 0; column < columns; column++) {
          if (budget.step()) yield;
          const x = column * numeric(entity, 44) - block.base[0] * sx, y = row * numeric(entity, 45) - block.base[1] * sy;
          const local: Transform = [c * sx, s * sx, -s * sy, c * sy, numeric(entity, 10) + c * x - s * y, numeric(entity, 20) + s * x + c * y];
          const [a,b,c0,d,tx,ty] = transform, [e,f,g,h,ux,uy] = local;
          yield* visit(block.entities, [a*e+c0*f,b*e+d*f,a*g+c0*h,b*g+d*h,a*ux+c0*uy+tx,b*ux+d*uy+ty], effectiveLayer);
        }
        active.delete(name); continue;
      }
      if (typeof parameters.layer === "string" && parameters.layer !== effectiveLayer) continue;
      let path: Path | undefined;
      if (entity.type === "LINE") path = { points: [[numeric(entity, 10), numeric(entity, 20)], [numeric(entity, 11), numeric(entity, 21)]], closed: false };
      else if (entity.type === "CIRCLE" || entity.type === "ARC" || entity.type === "ELLIPSE") {
        const ellipse = entity.type === "ELLIPSE", closed = entity.type === "CIRCLE";
        const start = closed ? 0 : numeric(entity, ellipse ? 41 : 50) * (ellipse ? 180 / Math.PI : 1);
        const end = closed ? 360 : numeric(entity, ellipse ? 42 : 51, ellipse ? Math.PI * 2 : 360) * (ellipse ? 180 / Math.PI : 1);
        const span = end - start;
        if (!Number.isFinite(span)) throw new TypeError("DXF arc angles must be finite");
        const sweep = span > 0 ? Math.min(360, span) : ((span % 360) + 360) % 360 || 360;
        const major: Vec2 = ellipse ? [numeric(entity, 11), numeric(entity, 21)] : [numeric(entity, 40), 0];
        if (Math.hypot(...major) === 0) continue;
        const points = yield* curve([numeric(entity, 10), numeric(entity, 20)], major, ellipse ? numeric(entity, 40, 1) : 1, start, sweep);
        path = { points, closed: Math.abs(sweep - 360) < 1e-8 };
        if (path.closed) points.pop();
      } else if (entity.type === "LWPOLYLINE" || entity.type === "POLYLINE") {
        const vertices: Vec2[] = [];
        if (entity.type === "LWPOLYLINE") {
          let vertex: Vec2 | undefined;
          for (const [code, text] of entity.groups) {
            if (budget.step()) yield;
            if (code !== 10 && code !== 20) continue;
            const value = Number(text);
            if (!Number.isFinite(value) || !text) throw new TypeError("Invalid numeric DXF data");
            if (code === 10) { budget.allocate(1, 0); vertex = [value,0]; vertices.push(vertex); }
            else if (vertex) vertex[1] = value;
          }
        } else {
          while (items[i + 1]?.type === "VERTEX") {
            if (budget.step()) yield;
            const vertex = items[++i]!; budget.allocate(1, 0);
            if (!validNumbers(vertex)) continue;
            vertices.push([numeric(vertex, 10), numeric(vertex, 20)]);
          }
        }
        path = { points: vertices, closed: (numeric(entity, 70) & 1) !== 0 };
      }
      if (!path || path.points.length < 2) continue;
      budget.allocate(path.points.length, 0);
      const reflected = numeric(entity, 230, 1) < 0 && entity.type !== "LINE" && entity.type !== "ELLIPSE";
      path.points = path.points.map(([x,y]) => { if (reflected) x = -x; return [transform[0]*x+transform[2]*y+transform[4],transform[1]*x+transform[3]*y+transform[5]]; });
      paths.push(path);
    }
  }
  yield* visit(drawing, [1,0,0,1,0,0], "0");
  const contours: Vec2[][] = [], open = paths.filter(path => !path.closed);
  for (const path of paths) if (path.closed && path.points.length >= 3) contours.push(path.points);
  let magnitude = 1;
  for (const path of paths) for (const point of path.points) { if (budget.step()) yield; magnitude = Math.max(magnitude, Math.abs(point[0]), Math.abs(point[1])); }
  const epsilon = Math.max(1e-7, magnitude * Number.EPSILON * 32);
  const same = (a: Vec2, b: Vec2): boolean => Math.hypot(a[0]-b[0], a[1]-b[1]) <= epsilon;
  while (open.length) {
    const points = open.shift()!.points;
    for (;;) {
      let found = false;
      for (let direction = 0; direction < 2 && !found; direction++) {
        if (direction) points.reverse();
        for (let i = 0; i < open.length; i++) {
          if (budget.step()) yield;
          const path = open[i]!;
          if (same(points.at(-1)!, path.points.at(-1)!)) path.points.reverse();
          if (!same(points.at(-1)!, path.points[0]!)) continue;
          budget.allocate(path.points.length - 1, 0);
          for (let j = 1; j < path.points.length; j++) points.push(path.points[j]!);
          open.splice(i, 1); found = true; break;
        }
      }
      if (!found) break;
    }
    if (same(points[0]!, points.at(-1)!)) points.pop();
    if (points.length >= 3) contours.push(points);
  }
  for (const contour of contours) for (const point of contour) {
    if (budget.step()) yield;
    point[0] = Math.round((point[0] - (origin[0] as number ?? 0)) * scale * 1024) / 1024;
    point[1] = Math.round((point[1] - (origin[1] as number ?? 0)) * scale * 1024) / 1024;
  }
  if (parameters.center === true) {
    const min: Vec2 = [Infinity,Infinity], max: Vec2 = [-Infinity,-Infinity];
    for (const contour of contours) for (const point of contour) { if (budget.step()) yield; for (const axis of [0,1] as const) { min[axis]=Math.min(min[axis],point[axis]); max[axis]=Math.max(max[axis],point[axis]); } }
    for (const contour of contours) for (const point of contour) { if (budget.step()) yield; point[0]-=(min[0]+max[0])/2; point[1]-=(min[1]+max[1])/2; }
  }
  return yield* normalizeContours(contours, budget);
}
