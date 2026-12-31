import { expect, test } from "vitest";
import { buildGeometry, evaluateScad, exportGeometry } from "./index.js";
import { cross, dot, meshBounds, subtract } from "./mesh.js";
import native from "./extrusion-cap.native.json" with { type: "json" };

// Native OFF output has six significant digits. Allow its decimal rounding.
function close(actual: number, expected: number): void {
  expect(Math.abs(actual - expected)).toBeLessThanOrEqual(2e-5 * Math.max(1, Math.abs(expected)));
}

test.each(native.cases)("matches native extrusion at the angular cap: $name", async reference => {
  const evaluation = await evaluateScad(reference.source);
  expect(evaluation.diagnostics).toEqual([]);
  const geometry = await buildGeometry(evaluation.scene);
  if (geometry?.dimension !== 3) throw new Error("Expected a solid");
  const output = await exportGeometry(geometry, { format: "off" });
  const result = await buildGeometry((await evaluateScad('import("out.off");')).scene, { readFile: async () => output });
  if (result?.dimension !== 3) throw new Error("Expected an exported solid");
  const middle = result.vertices.filter(p => p[2] === 3.5);
  expect(middle).toHaveLength(reference.middle.length);
  for (const point of reference.middle)
    expect(middle.some(p => p.every((v, i) => Math.abs(v - point[i]!) <= 2e-5 * Math.max(1, Math.abs(point[i]!))))).toBe(true);
  const bounds = meshBounds(result);
  for (const axis of [0, 1, 2]) {
    close(bounds.min[axis]!, reference.bounds[0]![axis]!);
    close(bounds.max[axis]!, reference.bounds[1]![axis]!);
  }
  let volume = 0, area = 0;
  const centroid = [0, 0, 0], edges = new Map<string, number[]>();
  for (const face of result.faces) {
    for (let i = 0; i < face.vertices.length; i++) {
      const a = face.vertices[i]!, b = face.vertices[(i + 1) % face.vertices.length]!;
      const key = `${Math.min(a, b)},${Math.max(a, b)}`;
      const directions = edges.get(key) ?? [];
      directions.push(a < b ? 1 : -1);
      edges.set(key, directions);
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
  expect([...edges.values()].every(directions => directions.length === 2 && directions[0]! + directions[1]! === 0)).toBe(true);
  close(volume, reference.volume);
  close(area, reference.area);
  for (const axis of [0, 1, 2]) close(centroid[axis]! / volume, reference.centroid[axis]!);
});
