import { expect, test } from "vitest";
import { evaluateScad, buildGeometry, meshVolume, meshBounds } from "./index.js";

test.each([1e6, 1e9, 1e11])("retains small solid features with a cutter of size %s", async size => {
  for (const operation of ["difference", "intersection"] as const) {
    const source = `${operation}(){cylinder(r=10,h=5,$fn=32);translate([0,0,-1])cube([${size},${size},7]);}`;
    const result = await buildGeometry((await evaluateScad(source)).scene);
    if (result?.dimension !== 3) throw new Error("Expected a solid");
    // Both native CGAL and Manifold give 1170.542094 / 390.180698 after
    // six-digit OFF serialization; the analytic polygon volumes are exact.
    const portion = operation === "difference" ? 0.75 : 0.25;
    expect(meshVolume(result)).toBeCloseTo(16 * 100 * Math.sin(Math.PI / 16) * 5 * portion, 4);
    const bounds = meshBounds(result), minimum = operation === "difference" ? -10 : 0;
    for (const axis of [0, 1]) { expect(bounds.min[axis]).toBeCloseTo(minimum, 5); expect(bounds.max[axis]).toBeCloseTo(10, 5); }
    expect(bounds.min[2]).toBeCloseTo(0, 5); expect(bounds.max[2]).toBeCloseTo(5, 5);
    const edges = new Map<string, number[]>();
    for (const face of result.faces) for (let i = 0; i < face.vertices.length; i++) {
      const a = face.vertices[i]!, b = face.vertices[(i + 1) % face.vertices.length]!, key = a < b ? `${a},${b}` : `${b},${a}`;
      const directions = edges.get(key) ?? []; directions.push(a < b ? 1 : -1); edges.set(key, directions);
    }
    for (const directions of edges.values()) expect(directions.sort()).toEqual([-1, 1]);
  }
});
