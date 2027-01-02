import { expect, test } from "vitest";
import { buildGeometry, evaluateScad, meshVolume } from "./index.js";

// Recorded OpenSCAD 2027.01.01 binary STL boundary coordinates.
test.each([{ delta: .4, minimum: 0 }, { delta: .400000002, minimum: 0 }, { delta: .400000005, minimum: -7.450580596923828e-9 }])("rounds offset $delta onto the native planar grid", async ({ delta, minimum }) => {
  const result = await buildGeometry((await evaluateScad(`offset(delta=${delta})polygon([[.4,0],[1,0],[1,1],[.4,1]]);`)).scene);
  if (result?.dimension !== 2) throw new Error("Expected a planar profile");
  expect(Math.min(...result.contours.flat().map(p => p[0]))).toBe(minimum);
});

test("still rejects offsets that cross the axis after planar rounding", async () => {
  const diagnostics: string[] = [];
  await buildGeometry((await evaluateScad('rotate_extrude()offset(delta=.400000005)polygon([[.4,0],[1,0],[1,1],[.4,1]]);')).scene,
    { onDiagnostic: d => diagnostics.push(d.message) });
  expect(diagnostics).toHaveLength(1);
  expect(diagnostics[0]).toContain("may not lie across the Y axis");
});

test("removes contours collapsed by offset rounding before another offset", async () => {
  const eroded = 'offset(delta=-.499999999)square([1,2]);';
  const shape = await buildGeometry((await evaluateScad(eroded)).scene);
  expect(shape).toMatchObject({ dimension: 2, contours: [] });
  const expanded = await buildGeometry((await evaluateScad('offset(delta=1)'+eroded)).scene);
  expect(expanded).toMatchObject({ dimension: 2, contours: [] });
});

test("revolves an offset that meets the rotation axis", async () => {
  const diagnostics: string[] = [];
  const result = await buildGeometry((await evaluateScad('rotate_extrude($fn=12)offset(delta=.4)polygon([[.4,0],[1,0],[1,1],[.4,1]]);')).scene,
    { onDiagnostic: d => diagnostics.push(d.message) });
  expect(diagnostics).toEqual([]);
  if (result?.dimension !== 3) throw new Error("Expected a solid");
  expect(meshVolume(result)).toBeCloseTo(10.584, 6);
});
