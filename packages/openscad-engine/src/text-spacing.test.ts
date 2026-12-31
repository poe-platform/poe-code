import { expect, test } from "vitest";
import { buildGeometry, evaluateScad, exportGeometry } from "./index.js";
import { cross, dot, meshBounds, subtract } from "./mesh.js";
import native from "./text-spacing.native.json" with { type: "json" };

// Recorded native output has six significant digits.
function close(actual: number, expected: number): void {
  expect(Math.abs(actual - expected)).toBeLessThanOrEqual(2e-5 * Math.max(1, Math.abs(expected)));
}

test.each([[0, "ECHO: [0, 0]"], [2, "ECHO: [34.9936, 0]"]] as const)("scales the complete kerned advance at spacing %s", async (spacing, expected) => {
  const result = await evaluateScad(`echo(textmetrics("AV",size=10,font="Liberation Sans:style=Regular",spacing=${spacing}).advance);`);
  expect(result.diagnostics).toEqual([]);
  expect(result.echoes.map(echo => echo.text)).toEqual([expected]);
});

test.each(native.metrics)("matches native text spacing metrics: $name", async reference => {
  const result = await evaluateScad(`m=textmetrics(${reference.parameters});echo([m.position,m.size,m.offset,m.advance,m.ascent,m.descent]);`);
  expect(result.diagnostics).toEqual([]);
  const actual = (JSON.parse(result.echoes[0]!.text.slice(6)) as (number | number[])[]).flat();
  const expected = reference.expected.flat();
  expect(actual).toHaveLength(expected.length);
  actual.forEach((value, i) => close(value, expected[i]!));
});

test.each(native.solids)("matches native spaced text solids: $name", async reference => {
  const evaluation = await evaluateScad(`linear_extrude(height=1)text(${reference.parameters});`);
  expect(evaluation.diagnostics).toEqual([]);
  const geometry = await buildGeometry(evaluation.scene);
  if (geometry?.dimension !== 3) throw new Error("Expected a text solid");
  const output = await exportGeometry(geometry, { format: "off" });
  const result = await buildGeometry((await evaluateScad('import("text.off");')).scene, { readFile: async () => output });
  if (result?.dimension !== 3) throw new Error("Expected an exported text solid");
  const bounds = meshBounds(result);
  for (const axis of [0, 1, 2]) {
    close(bounds.min[axis]!, reference.bounds[0]![axis]!);
    close(bounds.max[axis]!, reference.bounds[1]![axis]!);
  }
  let volume = 0, area = 0;
  const centroid = [0, 0, 0], edges = new Map<string, number>();
  for (const face of result.faces) {
    for (let i = 0; i < face.vertices.length; i++) {
      const a = face.vertices[i]!, b = face.vertices[(i + 1) % face.vertices.length]!;
      const key = `${Math.min(a, b)},${Math.max(a, b)}`;
      edges.set(key, (edges.get(key) ?? 0) + 1);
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
  expect([...edges.values()].every(count => count === 2)).toBe(true);
  close(volume, reference.volume);
  close(area, reference.area);
  for (const axis of [0, 1, 2]) close(centroid[axis]! / volume, reference.centroid[axis]!);
});
