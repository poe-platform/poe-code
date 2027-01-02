import { expect, test } from "vitest";
import { buildGeometry, evaluateScad, meshVolume } from "./index.js";

// OpenSCAD 2021.01 OFF exports recorded with two separate cubes, volumes 8 and 27.
test.each([
  ["child()", 8], ["child(1)", 27], ["child(undef)", 8],
  ["child([0,1])", 8], ["child(true)", 8], ["child(-1)", 0],
  ["child(0.9)", 8], ["children()", 35], ["children(undef)", 0],
  ["children([0,1])", 35], ["child(index=1)", 27], ["child(n=1)", 27],
  ["children(index=1)", 27], ["child(0/0)", 0], ["child(1/0)", 0],
  ["child(-0.9)", 8], ['child("1")', 8]
] as const)("selects native child geometry for %s", async (call, volume) => {
  const evaluated = await evaluateScad(`module pick(){${call};} pick(){cube(2);translate([10,0,0])cube(3);}`);
  const mesh = await buildGeometry(evaluated.scene);
  expect(mesh?.dimension === 3 ? meshVolume(mesh) : 0).toBeCloseTo(volume, 8);
});
