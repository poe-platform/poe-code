import type { GeometryAsset } from "./assets.js";
import type { GeometryBudget } from "./geometry-budget.js";
import type { Color, Mesh, Vec3 } from "./mesh.js";
import { triangulateFace, weldMesh } from "./topology.js";

function fields(line: string): string[] {
  const result: string[] = []; let start = -1;
  for (let i = 0; i <= line.length; i++) {
    const separator = i === line.length || line.charCodeAt(i) <= 32 || line[i] === "#";
    if (separator && start >= 0) { result.push(line.slice(start, i)); start = -1; }
    if (line[i] === "#") break;
    if (!separator && start < 0) start = i;
  }
  return result;
}

function* lines(source: string): Generator<string[], undefined> {
  let start = 0;
  while (start < source.length) {
    const end = source.indexOf("\n", start);
    const values = fields(source.slice(start, end < 0 ? source.length : end));
    if (values.length) yield values;
    start = end < 0 ? source.length : end + 1;
  }
}

function numeric(value: string | undefined): number {
  const number = value === undefined ? NaN : Number(value);
  if (!Number.isFinite(number)) throw new TypeError("invalid numeric geometry data");
  return number;
}

function integer(value: string | undefined): number {
  const number = numeric(value);
  if (!Number.isSafeInteger(number) || number < 0) throw new TypeError("invalid geometry count or index");
  return number;
}

export function* importMesh(asset: GeometryAsset, budget: GeometryBudget): Generator<void, Mesh> {
  const extension = asset.format ?? asset.filename.slice(asset.filename.lastIndexOf(".") + 1).toLowerCase();
  const mesh: Mesh = { dimension: 3, vertices: [], faces: [] };
  const { bytes } = asset;
  if (extension === "stl" && bytes.length >= 84 && new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint32(80, true) * 50 + 84 === bytes.length) {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength), count = view.getUint32(80, true);
    budget.allocate(count * 3, count);
    for (let i = 0; i < count; i++) {
      if (budget.step()) yield;
      const indices: number[] = [];
      for (let j = 0; j < 3; j++) {
        const offset = 84 + i * 50 + 12 + j * 12;
        const point: Vec3 = [view.getFloat32(offset, true), view.getFloat32(offset + 4, true), view.getFloat32(offset + 8, true)];
        if (!point.every(Number.isFinite)) throw new TypeError("non-finite STL vertex");
        indices.push(mesh.vertices.length); mesh.vertices.push(point);
      }
      mesh.faces.push({ vertices: indices });
    }
    return yield* weldMesh(mesh, budget);
  }
  const source = new TextDecoder().decode(bytes), input = lines(source);
  if (extension === "stl") {
    let vertices: number[] = [], solid = false;
    for (const line of input) {
      if (budget.step(line.length)) yield;
      const keyword = line[0]!.toLowerCase();
      if (keyword === "solid") solid = true;
      else if (keyword === "vertex") {
        if (!solid) throw new TypeError("invalid ASCII STL header");
        budget.allocate(1, 0); vertices.push(mesh.vertices.length);
        mesh.vertices.push([numeric(line[1]), numeric(line[2]), numeric(line[3])]);
      } else if (keyword === "endfacet") {
        if (vertices.length !== 3) throw new TypeError("STL facet must have three vertices");
        budget.allocate(0, 1); mesh.faces.push({ vertices }); vertices = [];
      }
    }
    if (!solid || vertices.length) throw new TypeError("invalid or truncated STL");
  } else if (extension === "off") {
    const header = input.next().value;
    if (!header || !["OFF", "COFF"].includes(header[0]!)) throw new TypeError("invalid OFF header");
    const counts = header.length > 1 ? header.slice(1) : input.next().value;
    const vertexCount = integer(counts?.[0]), faceCount = integer(counts?.[1]);
    budget.allocate(vertexCount, faceCount);
    for (let i = 0; i < vertexCount; i++) {
      if (budget.step()) yield;
      const row = input.next().value;
      mesh.vertices.push([numeric(row?.[0]), numeric(row?.[1]), numeric(row?.[2])]);
    }
    for (let i = 0; i < faceCount; i++) {
      if (budget.step()) yield;
      const row = input.next().value, count = integer(row?.[0]);
      if (!row || count > row.length - 1) throw new TypeError("truncated OFF face");
      const vertices = row.slice(1, count + 1).map(integer);
      if (vertices.some(index => index >= vertexCount)) throw new TypeError("OFF face index out of bounds");
      let color: Color | undefined;
      if (row.length >= count + 4) {
        const rgb = row.slice(count + 1, count + 4).map(numeric), divisor = rgb.some(n => n > 1) ? 255 : 1;
        color = [rgb[0]! / divisor, rgb[1]! / divisor, rgb[2]! / divisor, row[count + 4] === undefined ? 1 : numeric(row[count + 4]) / divisor];
      }
      for (const face of yield* triangulateFace(mesh, { vertices, ...(color ? { color } : {}) }, budget)) mesh.faces.push(face);
    }
  } else if (extension === "obj") {
    for (const row of input) {
      if (budget.step(row.length)) yield;
      if (row[0] === "v") { budget.allocate(1, 0); mesh.vertices.push([numeric(row[1]), numeric(row[2]), numeric(row[3])]); }
      else if (row[0] === "f") {
        const vertices = row.slice(1).map(word => {
          const number = numeric(word.split("/")[0]);
          const index = number < 0 ? mesh.vertices.length + number : number - 1;
          if (!Number.isSafeInteger(index) || index < 0 || index >= mesh.vertices.length) throw new TypeError("OBJ face index out of bounds");
          return index;
        });
        for (const face of yield* triangulateFace(mesh, { vertices }, budget)) mesh.faces.push(face);
      }
    }
  } else throw new Error(`Import format '${extension}' is not implemented`);
  return yield* weldMesh(mesh, budget);
}
