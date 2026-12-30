import type { GeometryAsset } from "./assets.js";
import type { GeometryBudget } from "./geometry-budget.js";
import type { Mesh } from "./mesh.js";
import { weldMesh } from "./topology.js";

export function* surfaceMesh(asset: GeometryAsset, center: boolean, invert: boolean, budget: GeometryBudget): Generator<void, Mesh> {
  let width = asset.image?.width ?? 0, height = asset.image?.height ?? 0, bottom = asset.image ? Infinity : 0;
  let values: Float64Array | number[] = asset.image?.values ?? [];
  if (!asset.image) {
    const rows: number[][] = [];
    const text = new TextDecoder().decode(asset.bytes);
    let row: number[] = [], token = "", comment = false;
    const finish = (): void => {
      if (!token) return;
      const value = Number(token); token = "";
      if (!Number.isFinite(value)) throw new TypeError("surface data must contain finite heights");
      budget.allocate(1, 0); row.push(value); bottom = Math.min(bottom, value - 1);
    };
    for (let i = 0; i <= text.length; i++) {
      if (budget.step()) yield;
      const c = text[i] ?? "\n";
      if (c === "\n" || c === "\r") {
        finish(); comment = false;
        if (row.length) { width = Math.max(width, row.length); rows.push(row); row = []; }
      } else if (!comment) {
        if (c === "#") { finish(); comment = true; }
        else if (c === " " || c === "\t") finish();
        else token += c;
      }
    }
    height = rows.length; budget.allocate(width * height, 0); values = new Float64Array(width * height);
    for (let y = 0; y < height; y++) for (let x = 0; x < rows[y]!.length; x++) {
      if (budget.step()) yield;
      values[y * width + x] = rows[y]![x]!;
    }
  } else {
    for (const value of values) { if (budget.step()) yield; bottom = Math.min(bottom, (invert ? -value : value) - 1); }
  }
  const mesh: Mesh = { dimension: 3, vertices: [], faces: [] };
  if (width < 2 || height < 2) return mesh;
  const perimeter = 2 * (width + height - 2), cells = (width - 1) * (height - 1);
  budget.allocate(width * height + cells + perimeter, 4 * cells + perimeter + 1);
  const ox = center ? -(width - 1) / 2 : 0, oy = center ? -(height - 1) / 2 : 0;
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    if (budget.step()) yield;
    mesh.vertices.push([x + ox, y + oy, values[y * width + x]! * (asset.image && invert ? -1 : 1)]);
  }
  for (let y = 0; y < height - 1; y++) for (let x = 0; x < width - 1; x++) {
    if (budget.step()) yield;
    const a = y * width + x, b = a + 1, c = b + width, d = a + width, mid = mesh.vertices.length;
    mesh.vertices.push([x + 0.5 + ox, y + 0.5 + oy, (mesh.vertices[a]![2] + mesh.vertices[b]![2] + mesh.vertices[c]![2] + mesh.vertices[d]![2]) / 4]);
    for (const [first, last] of [[a, b], [b, c], [c, d], [d, a]]) mesh.faces.push({ vertices: [first!, last!, mid] });
  }
  const boundary: number[] = [];
  for (let x = 0; x < width - 1; x++) boundary.push(x);
  for (let y = 0; y < height - 1; y++) boundary.push(y * width + width - 1);
  for (let x = width - 1; x > 0; x--) boundary.push((height - 1) * width + x);
  for (let y = height - 1; y > 0; y--) boundary.push(y * width);
  const firstBottom = mesh.vertices.length;
  for (const index of boundary) { if (budget.step()) yield; const point = mesh.vertices[index]!; mesh.vertices.push([point[0], point[1], bottom]); }
  for (let i = 0; i < boundary.length; i++) {
    if (budget.step()) yield;
    const next = (i + 1) % boundary.length;
    mesh.faces.push({ vertices: [boundary[next]!, boundary[i]!, firstBottom + i, firstBottom + next] });
  }
  mesh.faces.push({ vertices: boundary.map((_, i) => firstBottom + i).reverse() });
  return yield* weldMesh(mesh, budget);
}
