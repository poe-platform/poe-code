import { expect, test } from "vitest";
import { evaluateScad } from "./evaluate.js";
import { buildGeometry } from "./geometry.js";
import { cross, meshBounds, meshVolume, subtract, type Mesh, type Vec2 } from "./mesh.js";

async function extrude(profile: Vec2[], parameters: string): Promise<Mesh> {
  const source = `linear_extrude(height=7,twist=90,slices=4,${parameters})polygon(${JSON.stringify(profile)});`;
  const result = await buildGeometry((await evaluateScad(source)).scene);
  if (result?.dimension !== 3) throw new Error("Expected a solid");
  return result;
}

function expectMiddleRing(solid: Mesh, profile: Vec2[], counts: number[]): void {
  // Undo the middle ring's -45 degree rotation to inspect the actual edge positions.
  const ring = solid.vertices.filter(p => p[2] === 3.5).map(([x, y]) => [(x - y) / Math.SQRT2, (x + y) / Math.SQRT2]);
  expect(ring).toHaveLength(counts.reduce((a, b) => a + b, 0));
  for (const [i, count] of counts.entries()) {
    const a = profile[i]!, b = profile[(i + 1) % profile.length]!;
    for (let j = 0; j < count; j++) expect(ring).toContainEqual([
      // Polygon coordinates round to a 2^-27 grid before extrusion.
      expect.closeTo(a[0] + (b[0] - a[0]) * j / count, 8),
      expect.closeTo(a[1] + (b[1] - a[1]) * j / count, 8)
    ]);
  }
}

test.each([
  { parameters: "segments=13", counts: [2,4,2,4], volume: 42.8317806858, area: 85.7599567812 },
  { parameters: "$fa=70", counts: [1,2,1,2], volume: 44.7292343874, area: 85.9958342780 }
])("matches the native layout, volume and surface area for $parameters", async ({ parameters, counts, volume, area: expectedArea }) => {
  const profile: Vec2[] = [[0,0],[2,0],[2,3],[0,3]];
  const solid = await extrude(profile, parameters);
  expectMiddleRing(solid, profile, counts);
  // OpenSCAD 2026.11-RC1 OFF output is rounded to six significant digits.
  expect(meshVolume(solid)).toBeCloseTo(volume, 4);
  let area = 0;
  const edges = new Map<string, number>();
  for (const face of solid.faces) {
    const a = solid.vertices[face.vertices[0]!]!;
    for (let i = 1; i + 1 < face.vertices.length; i++)
      area += Math.hypot(...cross(subtract(solid.vertices[face.vertices[i]!]!, a), subtract(solid.vertices[face.vertices[i + 1]!]!, a))) / 2;
    for (let i = 0; i < face.vertices.length; i++) {
      const a = face.vertices[i]!, b = face.vertices[(i + 1) % face.vertices.length]!;
      const key = `${Math.min(a, b)},${Math.max(a, b)}`;
      edges.set(key, (edges.get(key) ?? 0) + (a < b ? 1 : -1));
    }
  }
  expect(area).toBeCloseTo(expectedArea, 4);
  expect([...edges.values()].every(count => count === 0)).toBe(true);
  expect(meshBounds(solid).min).toEqual([0,-2,0]);
  expect(meshBounds(solid).max).toEqual([expect.closeTo(3.5370054622640397, 9),3,7]);
});

test.each([
  { segments: 0, counts: [1,1,1,1] },
  { segments: 8, counts: [2,2,2,2] },
  { segments: 12, counts: [2,4,2,4] },
  { segments: 13, counts: [2,4,2,4] },
  { segments: 14, counts: [3,4,3,4] }
])("preserves equal-edge groups within the $segments segment cap", async ({ segments, counts }) => {
  const profile: Vec2[] = [[0,0],[2,0],[2,3],[0,3]];
  expectMiddleRing(await extrude(profile, `segments=${segments}`), profile, counts);
});

test.each([
  { segments: 6, counts: [2,1,2] },
  { segments: 7, counts: [2,2,3] },
  { segments: 8, counts: [3,2,3] }
])("allocates asymmetric triangle edges with a $segments segment cap", async ({ segments, counts }) => {
  const profile: Vec2[] = [[0,0],[4,0],[4,3]];
  expectMiddleRing(await extrude(profile, `segments=${segments}`), profile, counts);
});

test.each([
  { height: 2.001, segments: 7, counts: [1,1,1,1] },
  { height: 2.001, segments: 8, counts: [2,2,2,2] },
  { height: 2.003, segments: 6, counts: [1,2,1,2] }
])("groups nearly equal scores at height $height with a $segments segment cap", async ({ height, segments, counts }) => {
  const profile: Vec2[] = [[0,0],[2,0],[2,height],[0,height]];
  expectMiddleRing(await extrude(profile, `segments=${segments}`), profile, counts);
});

test.each([7,8,9,10])("groups equal scores across different subdivision counts at cap %i", async segments => {
  const profile: Vec2[] = [[0,0],[3,0],[3,5],[0,5]];
  expectMiddleRing(await extrude(profile, `segments=${segments}`), profile, segments < 10 ? [1,2,1,2] : [2,3,2,3]);
});

test.each([
  { parameters: "$fa=70,$fs=0.5", counts: [1,2,1,2] },
  { parameters: "$fa=70,$fs=2", counts: [1,2,1,2] },
  { parameters: "$fa=70,$fs=10", counts: [1,1,1,1] },
  { parameters: "$fa=40,$fs=2", counts: [1,2,1,2] },
  { parameters: "$fa=60,$fs=0.5", counts: [1,2,1,2] },
  { parameters: "$fa=90,$fs=0.5", counts: [1,1,1,1] },
  { parameters: "$fa=100,$fs=0.5", counts: [1,1,1,1] },
  { parameters: "$fa=130,$fs=0.5", counts: [1,1,1,1] },
  { parameters: "$fa=70,segments=0", counts: [1,1,1,1] },
  { parameters: "$fa=70,segments=5.9", counts: [1,1,1,1] },
  { parameters: "$fa=70,$fn=5.9", counts: [1,1,1,1] },
  { parameters: "$fa=70,$fn=8", counts: [2,2,2,2] }
])("preserves angular, length and explicit limits for $parameters", async ({ parameters, counts }) => {
  const profile: Vec2[] = [[0,0],[2,0],[2,3],[0,3]];
  expectMiddleRing(await extrude(profile, parameters), profile, counts);
});

test.each([0.5, 2])("rounds a fractional angular cap up for triangle edges at $fs=%s", async fs => {
  const profile: Vec2[] = [[0,0],[4,0],[4,3]];
  expectMiddleRing(await extrude(profile, `$fa=100,$fs=${fs}`), profile, [1,1,2]);
});
