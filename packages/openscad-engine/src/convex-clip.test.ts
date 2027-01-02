import { expect, test } from "vitest";
import { evaluateScad, buildGeometry, meshVolume, meshBounds } from "./index.js";
import native from "./convex-clip.native.json" with { type: "json" };

test.each(native)("bounds $mode convex clipping for $operation at offset $offset", async row => {
  const result = await buildGeometry((await evaluateScad(row.source)).scene, { maxOperations: 430_000 });
  if (result?.dimension !== 3) throw new Error("Expected a solid");
  expect(Math.abs(meshVolume(result) - row.volume) / row.volume).toBeLessThan(1e-5);
  const bounds = meshBounds(result);
  for (let axis = 0; axis < 3; axis++) {
    expect(bounds.min[axis]).toBeCloseTo(row.bounds.min[axis]!, 4);
    expect(bounds.max[axis]).toBeCloseTo(row.bounds.max[axis]!, 4);
  }
  const edges = new Map<string, number[]>();
  for (const face of result.faces) for (let i = 0; i < face.vertices.length; i++) {
    const a = face.vertices[i]!, b = face.vertices[(i + 1) % face.vertices.length]!, key = a < b ? `${a},${b}` : `${b},${a}`;
    const directions = edges.get(key) ?? []; directions.push(a < b ? 1 : -1); edges.set(key, directions);
  }
  for (const directions of edges.values()) expect(directions.sort()).toEqual([-1, 1]);
});

test.each([1e6, 1e9])("keeps plane bounds conservative at coordinates %s", async offset => {
  const row = native.find(row => row.operation === "difference" && row.offset === 0.5 && row.mode === "nested")!;
  const source = row.source.replaceAll("sphere(", `translate([${offset},${-offset},${offset}])sphere(`);
  const result = await buildGeometry((await evaluateScad(source)).scene, { maxOperations: 430_000 });
  if (result?.dimension !== 3) throw new Error("Expected a translated solid");
  expect(Math.abs(meshVolume(result) - row.volume) / row.volume).toBeLessThan(1e-5);
  const bounds = meshBounds(result), translation = [offset, -offset, offset];
  for (let axis = 0; axis < 3; axis++) {
    expect(bounds.min[axis]! - translation[axis]!).toBeCloseTo(row.bounds.min[axis]!, 4);
    expect(bounds.max[axis]! - translation[axis]!).toBeCloseTo(row.bounds.max[axis]!, 4);
  }
});

test("subtracts coincident curved boundaries without leaving coplanar faces", async () => {
  const result = await buildGeometry((await evaluateScad('$fn=32;difference(){sphere(5);sphere(5);}')).scene);
  expect(result?.dimension === 3 && result.faces.length).toBe(0);
});
