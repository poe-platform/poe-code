import { expect, test } from "vitest";
import { buildGeometry, evaluateScad, meshVolume } from "./index.js";
import type { Diagnostic } from "./ast.js";

const plate = "module plate(z){translate([0,0,z])polyhedron([[0,0,0],[2,0,0],[0,3,0]],[[0,1,2]]);}";

// OpenSCAD 2026.11-RC1 Manifold OFF exports: direct hull inputs may be
// surfaces, but the implicit unions below must first reject open solids.
test.each([
  ["hull(){plate(0);plate(2);}", 6, false],
  ["hull()union(){plate(0);plate(2);}", 0, true],
  ["hull()for(z=[0,2])plate(z);", 0, true],
  ["hull(){union()plate(0);plate(2);}", 6, false],
  ["hull(){union(){plate(0);cube(1);}plate(2);}", 13 / 3, true],
  ["hull(){translate([1,0,0]){plate(0);plate(2);}cube(1);}", 1, true],
  ["hull(){union(){cube(1);translate([2,0,0])cube(1);}plate(2);}", 53 / 6, false],
  ["hull(){group(){plate(0);plate(2);}cube(1);}", 1, true],
  ["hull(){union(){plate(0);cube(0);}plate(2);}", 6, false],
  ["hull(){union(){plate(0);square(2);}plate(2);}", 6, false]
] as const)("evaluates hull union operands: %s", async (source, volume, invalid) => {
  const diagnostics: Diagnostic[] = [];
  const mesh = await buildGeometry((await evaluateScad(plate + source)).scene, { onDiagnostic: d => diagnostics.push(d) });
  expect(mesh?.dimension === 3 ? meshVolume(mesh) : 0).toBeCloseTo(volume, 8);
  expect(diagnostics.some(d => d.message.includes("mesh is not closed"))).toBe(invalid);
});

test("keeps valid grouped hulls within a bounded geometry budget", async () => {
  const mesh = await buildGeometry((await evaluateScad("hull()for(i=[0:49])translate([i/50,0,0])cube(1);")).scene, { maxOperations: 50_000 });
  if (mesh?.dimension !== 3) throw new Error("Expected hull of overlapping cubes");
  expect(meshVolume(mesh)).toBeCloseTo(1.98, 8);
});
