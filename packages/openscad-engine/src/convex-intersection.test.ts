import { expect, test } from "vitest";
import { evaluateScad, buildGeometry, meshVolume } from "./index.js";

// Recorded native OpenSCAD binary STL volumes.
test.each([[16, 164.35076321426857], [24, 173.9071285001182], [32, 177.47706232387753]] as const)(
  "retains convex classification through repeated %i-facet intersections", async (n, volume) => {
  const scene = (await evaluateScad(`$fn=${n};intersection(){intersection(){sphere(5);translate([3,0,0])sphere(5);}translate([0,3,0])sphere(5);}`)).scene;
  const geometry = await buildGeometry(scene, { maxOperations: n * n * 200 });
  if (geometry?.dimension !== 3) throw new Error("Expected a solid");
  expect(geometry.convex).toBe(true);
  expect(meshVolume(geometry)).toBeCloseTo(volume, 4);
  const edges = new Map<string, number>();
  for (const face of geometry.faces) for (let i = 0; i < face.vertices.length; i++) {
    const a = face.vertices[i]!, b = face.vertices[(i + 1) % face.vertices.length]!;
    const key = `${Math.min(a, b)},${Math.max(a, b)}`;
    edges.set(key, (edges.get(key) ?? 0) + (a < b ? 1 : -1));
  }
  expect([...edges.values()].every(balance => balance === 0)).toBe(true);
});

test("does not classify a hollow intersection as convex", async () => {
  const source = "intersection(){difference(){cube(4);translate([1,1,-1])cube([2,2,6]);}cube([4,4,2]);}";
  const geometry = await buildGeometry((await evaluateScad(source)).scene);
  if (geometry?.dimension !== 3) throw new Error("Expected a solid");
  expect(geometry.convex).not.toBe(true);
  expect(meshVolume(geometry)).toBeCloseTo(24, 8);
});
