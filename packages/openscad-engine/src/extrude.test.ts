import { expect, test } from "vitest";
import { evaluateScad } from "./evaluate.js";
import { buildGeometry, type Mesh } from "./geometry.js";
import { cross, dot, subtract, meshVolume } from "./mesh.js";
import native from "./extrude.native.json" with { type: "json" };

async function mesh(source: string): Promise<Mesh> {
  const result = await buildGeometry((await evaluateScad(source)).scene);
  if (result?.dimension !== 3) throw new Error("Expected a solid");
  return result;
}

test.each(native.cases)("matches transformed extrusion refinement: $name", async reference => {
  const result = await mesh(reference.source);
  const middle = result.vertices.filter(p => Math.abs(p[2] - reference.middle[0]![2]!) < 1e-8);
  expect(middle).toHaveLength(reference.middle.length);
  for (const point of reference.middle) {
    expect(middle.some(p => p.every((v, i) => Math.abs(v - point[i]!) < 1e-5))).toBe(true);
  }
  let area = 0, volume = 0;
  const centroid = [0, 0, 0], edges = new Map<string, number>();
  for (const face of result.faces) {
    for (let i = 0; i < face.vertices.length; i++) {
      const a = face.vertices[i]!, b = face.vertices[(i + 1) % face.vertices.length]!;
      const key = `${Math.min(a, b)},${Math.max(a, b)}`;
      edges.set(key, (edges.get(key) ?? 0) + (a < b ? 1 : -1));
    }
    const a = result.vertices[face.vertices[0]!]!;
    for (let i = 1; i + 1 < face.vertices.length; i++) {
      const b = result.vertices[face.vertices[i]!]!, c = result.vertices[face.vertices[i + 1]!]!;
      const v = dot(a, cross(b, c)) / 6;
      volume += v;
      area += Math.hypot(...cross(subtract(b, a), subtract(c, a))) / 2;
      for (const axis of [0, 1, 2] as const) centroid[axis]! += v * (a[axis] + b[axis] + c[axis]) / 4;
    }
  }
  expect([...edges.values()].every(count => count === 0)).toBe(true);
  // Native OFF coordinates have six significant digits.
  expect(volume).toBeCloseTo(reference.volume, 3);
  expect(area).toBeCloseTo(reference.area, 3);
  for (const axis of [0, 1, 2]) expect(centroid[axis]! / volume).toBeCloseTo(reference.centroid[axis]!, 4);
});

test.each([180, -180])("measures interior slice maxima for twist %s", async twist => {
  // The four-unit horizontal edges reach length six at the middle slice;
  // their endpoint lengths are only four and two. Vertical edges peak at two.
  for (const [quality, count] of [["$fs=2", 8], ["$fs=1", 16], ["$fs=2,$fa=90", 4]] as const) {
    const result = await mesh(`linear_extrude(8,twist=${twist},slices=4,scale=[0.5,2],${quality})square([4,1]);`);
    expect(result.vertices.filter(p => p[2] === 4), quality).toHaveLength(count);
  }
});

test.each([0.5, 1, 1.5])("preserves uniform scaling %s", async scale => {
  const result = await mesh(`linear_extrude(8,twist=90,slices=4,scale=${scale})square([4,1]);`);
  expect(result.vertices.filter(p => p[2] === 4)).toHaveLength(scale > 1 ? 8 : 6);
  const coarse = await mesh(`linear_extrude(8,twist=90,slices=4,scale=${scale},segments=0)square([4,1]);`);
  expect(coarse.vertices.filter(p => p[2] === 4)).toHaveLength(4);
  expect(meshVolume(coarse)).toBeGreaterThan(0);
});

test("bounds the work spent scanning transformed slices", async () => {
  const scene = (await evaluateScad("linear_extrude(8,twist=180,slices=1000000,scale=[0.5,2])square([4,1]);")).scene;
  await expect(buildGeometry(scene, { maxOperations: 1000 })).rejects.toThrow("geometry operation limit exceeded");
});
