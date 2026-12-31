import { expect, test } from "vitest";
import { buildGeometry, evaluateScad, meshBounds, meshVolume } from "./index.js";

// Recorded against OpenSCAD 2026.11-RC1. The older 2021 release ignores h.
test.each([
  ["h=7", 7, false],
  ["h=7,height=3", 3, true],
  ["height=3,h=7", 3, true],
  ["h=7,2", 2, true],
  ["2,h=7", 2, true],
  ["height=undef,h=7", 7, false],
  ["h=7,height=undef", 7, false],
  ["height=3,h=undef", 3, false],
  ["height=\"x\",h=7", 100, true],
  ["h=\"x\"", 100, false],
  ["h=undef", 100, false],
  ["1,[0,0,1],1,false,0,1,0,1,7", 1, true]
] as const)("resolves the extrusion height for %s", async (parameters, height, conflict) => {
  const evaluated = await evaluateScad(`linear_extrude(${parameters})square([2,3]);`);
  expect(evaluated.diagnostics.filter(diagnostic => diagnostic.message.includes("Unexpected argument"))).toEqual([]);
  expect(evaluated.diagnostics.some(diagnostic => diagnostic.message === 'Specified both "height" and "h"')).toBe(conflict);
  const geometry = await buildGeometry(evaluated.scene);
  if (geometry?.dimension !== 3) throw new Error("Expected an extrusion");
  expect(meshBounds(geometry)).toEqual({ min: [0, 0, 0], max: [2, 3, height] });
  expect(meshVolume(geometry)).toBeCloseTo(6 * height, 10);
});

test.each([
  ["h=7,v=[3,0,4]", [6.2, 3, 5.6], 33.6],
  ["h=undef,v=[3,0,4]", [5, 3, 4], 24]
] as const)("combines the height alias with an extrusion vector: %s", async (parameters, bounds, volume) => {
  const evaluated = await evaluateScad(`linear_extrude(${parameters})square([2,3]);`);
  expect(evaluated.diagnostics).toEqual([]);
  const geometry = await buildGeometry(evaluated.scene);
  if (geometry?.dimension !== 3) throw new Error("Expected an extrusion");
  for (const axis of [0, 1, 2]) expect(meshBounds(geometry).max[axis]).toBeCloseTo(bounds[axis]!, 10);
  expect(meshVolume(geometry)).toBeCloseTo(volume, 10);
});
