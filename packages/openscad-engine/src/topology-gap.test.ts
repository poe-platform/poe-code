import { expect, test } from "vitest";
import { buildGeometry, evaluateScad, meshVolume } from "./index.js";
import native from "./topology-gap.native.json" with { type: "json" };

test.each(native.cases.flatMap(row => [0.1, 1, 10].map(scale => ({ ...row, scale }))))(
  "preserves separate closed surfaces for $name at scale $scale", async ({ source, volume, scale }) => {
  const result = await buildGeometry((await evaluateScad(`scale(${scale})${source}`)).scene);
  if (result?.dimension !== 3) throw new Error("Expected a solid");
  expect(meshVolume(result) / scale ** 3).toBeCloseTo(volume, 8);
  const balances = new Map<string, number>();
  for (const face of result.faces) {
    // Every face stays on its own side of the positive gap. Balanced edges
    // alone would also accept a mesh that had welded the two slabs together.
    const sides = face.vertices.map(index => result.vertices[index]![0] > 2 * scale);
    expect(sides.every(side => side === sides[0])).toBe(true);
    for (let i = 0; i < face.vertices.length; i++) {
      const a = face.vertices[i]!, b = face.vertices[(i + 1) % face.vertices.length]!;
      const key = `${Math.min(a, b)},${Math.max(a, b)}`;
      balances.set(key, (balances.get(key) ?? 0) + (a < b ? 1 : -1));
    }
  }
  expect([...balances.values()].filter(balance => balance !== 0)).toEqual([]);
  expect(result.vertices.some(point => point[0] === 2 * scale)).toBe(true);
  expect(Math.min(...result.vertices.filter(point => point[0] > 2 * scale).map(point => point[0]))).toBeGreaterThan(2 * scale);
});

test.each([4, 32, 128])("bounds repair work for %i disjoint holed cells", async count => {
  const source = `for(i=[0:${count - 1}])translate([i*2.000000001,0,0])difference(){cube([2,2,1]);translate([.75,.625,0])cube([.5,.75,1]);}`;
  const result = await buildGeometry((await evaluateScad(source)).scene, { maxOperations: count * (2000 + 1000 * Math.ceil(Math.log2(count))) });
  if (result?.dimension !== 3) throw new Error("Expected a solid");
  expect(meshVolume(result)).toBeCloseTo(count * 3.625, 8);
  const balances = new Map<string, number>();
  for (const face of result.faces) for (let i = 0; i < face.vertices.length; i++) {
    const a = face.vertices[i]!, b = face.vertices[(i + 1) % face.vertices.length]!;
    const key = `${Math.min(a, b)},${Math.max(a, b)}`;
    balances.set(key, (balances.get(key) ?? 0) + (a < b ? 1 : -1));
  }
  expect([...balances.values()].filter(balance => balance !== 0)).toEqual([]);
});

test.each(["difference", "intersection"])("repairs rounded intersections from a large %s cutter", async operation => {
  const source = `${operation}(){for(i=[0:3])translate([i*2.00000001,0,0])difference(){cube([2,2,1]);translate([.75,.625,0])cube([.5,.75,1]);}translate([-1,-1,-1])cube([100000,100000,1.5]);}`;
  const result = await buildGeometry((await evaluateScad(source)).scene);
  if (result?.dimension !== 3) throw new Error("Expected a solid");
  expect(meshVolume(result)).toBeCloseTo(7.25, 8);
  const balances = new Map<string, number>();
  for (const face of result.faces) for (let i = 0; i < face.vertices.length; i++) {
    const a = face.vertices[i]!, b = face.vertices[(i + 1) % face.vertices.length]!;
    const key = `${Math.min(a, b)},${Math.max(a, b)}`;
    balances.set(key, (balances.get(key) ?? 0) + (a < b ? 1 : -1));
  }
  expect([...balances.values()].filter(balance => balance !== 0)).toEqual([]);
});
