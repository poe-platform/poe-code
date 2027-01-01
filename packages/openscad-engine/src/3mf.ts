import type { GeometryAsset } from "./assets.js";
import type { GeometryBudget } from "./geometry-budget.js";
import { transformMesh, type Color, type Matrix, type Mesh, type Vec3 } from "./mesh.js";
import { parseXml, type XmlElement } from "./xml.js";
import { weldMesh } from "./topology.js";
import { writeZip } from "./zip.js";

function localName(element: XmlElement): string { return element.name.slice(element.name.indexOf(":") + 1); }

function number(value: string | undefined): number {
  if (value === undefined || !value.trim() || !Number.isFinite(Number(value))) throw new TypeError("invalid numeric 3MF data");
  return Number(value);
}

function index(value: string | undefined): number {
  const result = number(value);
  if (!Number.isSafeInteger(result) || result < 0) throw new TypeError("invalid 3MF index");
  return result;
}

function color(value: string | undefined): Color {
  if (!value || value[0] !== "#" || ![7, 9].includes(value.length) || [...value.slice(1)].some(c => !"0123456789abcdefABCDEF".includes(c))) throw new TypeError("invalid 3MF color");
  return [Number.parseInt(value.slice(1, 3), 16) / 255, Number.parseInt(value.slice(3, 5), 16) / 255, Number.parseInt(value.slice(5, 7), 16) / 255, value.length === 9 ? Number.parseInt(value.slice(7, 9), 16) / 255 : 1];
}

export function* import3mf(asset: GeometryAsset, budget: GeometryBudget): Generator<void, Mesh> {
  const parts = asset.archive!;
  const relationships = parts.get("_rels/.rels");
  if (!relationships) throw new TypeError("3MF package has no root relationships");
  const relations = yield* parseXml(new TextDecoder().decode(relationships), budget);
  const target = relations.children.find(item => localName(item) === "Relationship" && item.attributes.Type === "http://schemas.microsoft.com/3dmanufacturing/2013/01/3dmodel");
  if (!target || target.attributes.TargetMode === "External") throw new TypeError("3MF package has no internal model relationship");
  const path = decodeURIComponent(target.attributes.Target ?? "").split("/").filter(part => part && part !== ".");
  if (path.includes("..")) throw new TypeError("invalid 3MF model path");
  const bytes = parts.get(path.join("/"));
  if (!bytes) throw new TypeError("3MF model part is missing");
  const document = yield* parseXml(new TextDecoder().decode(bytes), budget);
  if (localName(document) !== "model") throw new TypeError("invalid 3MF model");
  const resources = document.children.find(item => localName(item) === "resources"), build = document.children.find(item => localName(item) === "build");
  if (!resources || !build) throw new TypeError("3MF model requires resources and build items");
  const objects = new Map<number, XmlElement>(), materials = new Map<number, { kind: "basematerials" | "colorgroup"; colors: Color[] }>(), ids = new Set<number>();
  for (const resource of resources.children) {
    if (budget.step()) yield;
    const id = index(resource.attributes.id);
    if (!id || ids.has(id)) throw new TypeError("duplicate or invalid 3MF resource id");
    ids.add(id);
    const kind = localName(resource);
    if (kind === "object") objects.set(id, resource);
    else if (kind === "basematerials" || kind === "colorgroup") {
      const colors: Color[] = [];
      for (const entry of resource.children) { if (budget.step()) yield; colors.push(color(entry.attributes.displaycolor ?? entry.attributes.color)); }
      budget.allocate(colors.length, 0); materials.set(id, { kind, colors });
    }
  }
  const active = new Set<number>(), cache = new Map<number, Mesh>();
  const paint = (pid: string | undefined, selected: string | undefined, p2: string | undefined, p3: string | undefined): Color | undefined => {
    if (pid === undefined) return undefined;
    const material = materials.get(index(pid));
    // Native import keeps meshes with texture, composite or multi-property
    // groups, but does not apply those properties as face colors.
    if (!material) return undefined;
    const result = material.colors[index(selected)];
    if (!result) throw new TypeError("3MF material index out of bounds");
    if (material.kind === "basematerials") return result;
    const second = material.colors[index(p2 ?? selected)], third = material.colors[index(p3 ?? selected)];
    if (!second || !third) throw new TypeError("3MF material index out of bounds");
    // Native import treats transparent black as an unset vertex color and
    // averages the remaining valid triples into one quantized face color.
    if ([result, second, third].some(tint => tint.every(value => value === 0))) return undefined;
    const average: Color = [0, 0, 0, 0];
    for (let channel = 0; channel < 4; channel++) {
      average[channel] = Math.floor((Math.round(result[channel]! * 255) + Math.round(second[channel]! * 255) + Math.round(third[channel]! * 255)) / 3) / 255;
    }
    return average;
  };
  function* assemble(items: XmlElement[]): Generator<void, Mesh> {
    const result: Mesh = { dimension: 3, vertices: [], faces: [] };
    for (const item of items) {
      if (budget.step()) yield;
      if (item.attributes.printable === "0" || item.attributes.printable === "false") continue;
      let mesh = yield* object(index(item.attributes.objectid));
      if (item.attributes.transform !== undefined) {
        const values: number[] = [], source = item.attributes.transform; let token = "";
        for (let i = 0; i <= source.length; i++) {
          if (i === source.length || " \t\r\n".includes(source[i]!)) { if (token) { values.push(number(token)); token = ""; } }
          else token += source[i];
        }
        if (values.length !== 12) throw new TypeError("3MF transform requires twelve numbers");
        const matrix = [values.slice(0, 3), values.slice(3, 6), values.slice(6, 9), values.slice(9, 12)] as Matrix;
        mesh = yield* transformMesh(mesh, matrix, budget);
      }
      const offset = result.vertices.length;
      budget.allocate(mesh.vertices.length, mesh.faces.length);
      for (const point of mesh.vertices) { if (budget.step()) yield; result.vertices.push(point); }
      for (const face of mesh.faces) { if (budget.step()) yield; result.faces.push({ ...face, vertices: face.vertices.map(i => i + offset) }); }
    }
    return result;
  }
  function* object(id: number): Generator<void, Mesh> {
    const cached = cache.get(id); if (cached) return cached;
    const resource = objects.get(id);
    if (!resource) throw new TypeError("3MF object reference is missing");
    if (active.has(id)) throw new TypeError("recursive 3MF component reference");
    if (active.size >= 128) throw new RangeError("3MF component depth limit exceeded");
    active.add(id);
    const source = resource.children.find(item => localName(item) === "mesh"), components = resource.children.find(item => localName(item) === "components");
    if (Boolean(source) === Boolean(components)) throw new TypeError("3MF object requires one mesh or component list");
    let result: Mesh = { dimension: 3, vertices: [], faces: [] };
    if (components) result = yield* assemble(components.children.filter(item => localName(item) === "component"));
    else {
      const vertices = source!.children.find(item => localName(item) === "vertices"), triangles = source!.children.find(item => localName(item) === "triangles");
      if (!vertices || !triangles) throw new TypeError("incomplete 3MF mesh");
      for (const vertex of vertices.children) {
        if (budget.step()) yield;
        if (localName(vertex) !== "vertex") continue;
        budget.allocate(1, 0); result.vertices.push([number(vertex.attributes.x), number(vertex.attributes.y), number(vertex.attributes.z)] as Vec3);
      }
      for (const triangle of triangles.children) {
        if (budget.step()) yield;
        if (localName(triangle) !== "triangle") continue;
        const p = triangle.attributes, vertices = [index(p.v1), index(p.v2), index(p.v3)];
        if (vertices.some(i => i >= result.vertices.length)) throw new TypeError("3MF triangle index out of bounds");
        const selected = p.p1 ?? resource.attributes.pindex;
        const tint = paint(p.pid ?? resource.attributes.pid, selected, p.p2, p.p3);
        budget.allocate(0, 1); result.faces.push({ vertices, ...(tint ? { color: tint } : {}) });
      }
    }
    active.delete(id); cache.set(id, result); return result;
  }
  // Like OpenSCAD, import preserves coordinate values rather than applying
  // the package's descriptive unit to the surrounding SCAD model.
  return yield* weldMesh(yield* assemble(build.children.filter(item => localName(item) === "item")), budget);
}

export function* export3mf(mesh: Mesh, maximum: number, budget: GeometryBudget): Generator<void, Uint8Array> {
  const colors = new Map<string, number>(), faceColors: number[] = [];
  for (const face of mesh.faces) {
    if (budget.step()) yield;
    const tint = face.color ?? [1, 0.67, 0.17, 1];
    if (!tint.every(Number.isFinite)) throw new TypeError("non-finite 3MF color");
    const key = "#" + tint.map(n => Math.round(Math.max(0, Math.min(1, n)) * 255).toString(16).padStart(2, "0")).join("");
    let id = colors.get(key);
    if (id === undefined) { budget.allocate(1, 0); id = colors.size; colors.set(key, id); }
    faceColors.push(id);
  }
  const chunks: string[] = []; let length = 0;
  const write = (text: string): void => {
    length += text.length;
    if (length > maximum) throw new RangeError("output byte limit exceeded");
    chunks.push(text);
  };
  write('<?xml version="1.0" encoding="UTF-8"?><model xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02" unit="millimeter" xml:lang="en-US"><resources><basematerials id="1">');
  for (const [color, id] of colors) { if (budget.step()) yield; write(`<base name="Color ${id}" displaycolor="${color}"/>`); }
  write(`</basematerials><object id="2" type="model"${colors.size ? ' pid="1" pindex="0"' : ""}><mesh><vertices>`);
  for (const point of mesh.vertices) {
    if (budget.step()) yield;
    if (!point.every(Number.isFinite)) throw new TypeError("non-finite 3MF vertex");
    write(`<vertex x="${point[0]}" y="${point[1]}" z="${point[2]}"/>`);
  }
  write("</vertices><triangles>");
  for (let i = 0; i < mesh.faces.length; i++) {
    if (budget.step()) yield;
    const face = mesh.faces[i]!;
    write(`<triangle v1="${face.vertices[0]}" v2="${face.vertices[1]}" v3="${face.vertices[2]}" pid="1" p1="${faceColors[i]}"/>`);
  }
  write('</triangles></mesh></object></resources><build><item objectid="2"/></build></model>');
  const encoder = new TextEncoder();
  const files = new Map([
    ["3D/3dmodel.model", encoder.encode(chunks.join(""))],
    ["[Content_Types].xml", encoder.encode('<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="model" ContentType="application/vnd.ms-package.3dmanufacturing-3dmodel+xml"/></Types>')],
    ["_rels/.rels", encoder.encode('<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Type="http://schemas.microsoft.com/3dmanufacturing/2013/01/3dmodel" Target="/3D/3dmodel.model" Id="model"/></Relationships>')]
  ]);
  return yield* writeZip(files, maximum, budget);
}
