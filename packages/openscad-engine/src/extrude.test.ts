import { expect, test } from "vitest";
import { evaluateScad } from "./evaluate.js";
import { buildGeometry, type Mesh } from "./geometry.js";
import { cross, dot, subtract, meshVolume, type Vec2 } from "./mesh.js";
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

test.each([
  { options: "", counts: [3, 2, 3] },
  { options: ",twist=0", counts: [3, 2, 3] },
  { options: ",$fs=0.5", counts: [9, 7, 10] },
  { options: ",$fs=10", counts: [1, 1, 1] },
  { options: ",segments=0", counts: [1, 1, 1] },
  { options: ",segments=0,$fn=12", counts: [1, 1, 1] },
  { options: ",$fn=8,$fs=10", counts: [3, 2, 3] },
  { options: ",$fa=90,$fs=0.5", counts: [1, 1, 2] }
])("refines untwisted unequal scaling with $options", async ({ options, counts }) => {
  const profile: Vec2[] = [[0, 0], [4, 1], [2, 3]];
  const result = await mesh(`linear_extrude(7,slices=4,scale=[0.5,1.5]${options})polygon(${JSON.stringify(profile)});`);
  const ring = result.vertices.filter(p => p[2] === 3.5).map(([x, y]) => [x / 0.75, y / 1.25]);
  expect(ring).toHaveLength(counts.reduce((a, b) => a + b, 0));
  for (const [i, count] of counts.entries()) {
    const a = profile[i]!, b = profile[(i + 1) % profile.length]!;
    for (let j = 0; j < count; j++) expect(ring).toContainEqual([
      expect.closeTo(a[0] + (b[0] - a[0]) * j / count, 9),
      expect.closeTo(a[1] + (b[1] - a[1]) * j / count, 9)
    ]);
  }
});

test.each([0.5, 1, 1.5])("preserves untwisted uniform scaling %s", async scale => {
  const source = `linear_extrude(7,slices=4,scale=${scale})polygon([[0,0],[4,1],[2,3]]);`;
  const result = await mesh(source);
  expect(result.vertices.filter(p => p[2] === 3.5)).toHaveLength(3);
  expect(meshVolume(result)).toBeCloseTo(5 * 7 * (1 + scale + scale * scale) / 3, 9);
  expect(await mesh(source.replace("slices=4", "slices=4,segments=0"))).toEqual(result);
});

test("refines untwisted outer and hole contours independently", async () => {
  const result = await mesh("linear_extrude(7,slices=4,scale=[0.5,1.5])difference(){square(10);translate([2,2])polygon([[0,0],[4,1],[2,3]]);}");
  const ring = result.vertices.filter(p => p[2] === 3.5).map(([x, y]) => [x / 0.75, y / 1.25]);
  const hole = ring.filter(([x, y]) => x! > 0 && x! < 10 && y! > 0 && y! < 10);
  expect(ring).toHaveLength(26 + 8);
  expect(hole).toHaveLength(8);
  for (const [x, y] of [[0, 0], [4 / 3, 1 / 3], [8 / 3, 2 / 3], [4, 1], [3, 2], [2, 3], [4 / 3, 2], [2 / 3, 1]])
    expect(hole).toContainEqual([expect.closeTo(x! + 2, 9), expect.closeTo(y! + 2, 9)]);
});

test("bounds the work spent scanning transformed slices", async () => {
  const scene = (await evaluateScad("linear_extrude(8,twist=180,slices=1000000,scale=[0.5,2])square([4,1]);")).scene;
  await expect(buildGeometry(scene, { maxOperations: 1000 })).rejects.toThrow("geometry operation limit exceeded");
});
