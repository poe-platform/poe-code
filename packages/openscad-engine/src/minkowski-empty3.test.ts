import { expect, test } from "vitest";
import type { Diagnostic } from "./ast.js";
import { evaluateScad } from "./evaluate.js";
import { buildGeometry } from "./geometry.js";
import { meshBounds, meshVolume } from "./mesh.js";

const emptySolids = [
  "cube(0);",
  "sphere(0);",
  "difference(){cube(1);cube(1);}",
  "intersection(){cube(1);translate([3,0,0])cube(1);}"
];

for (const scale of [1, 2]) {
  for (const position of ["first", "last", "between"]) {
    test.each(emptySolids)(`ignores empty 3D operand %s at ${position}, scale ${scale}`, async empty => {
      const solid = "cube([2,3,4]);";
      const children = position === "first" ? empty + solid : solid + empty
        + (position === "between" ? "translate([3,0,0])cube([1,3,4]);" : "");
      const diagnostics: Diagnostic[] = [];
      const evaluated = await evaluateScad(`scale(${scale}){minkowski(){${children}}translate([20,0,0])cube(1);}`);
      const result = await buildGeometry(evaluated.scene, { onDiagnostic: diagnostic => diagnostics.push(diagnostic) });
      if (result?.dimension !== 3) throw new Error("Expected a solid");
      // Analytic cuboid sums: 2×3×4 or 3×6×8, plus a distant unit marker.
      expect(meshVolume(result)).toBeCloseTo((position === "between" ? 145 : 25) * scale ** 3, 8);
      expect(meshBounds(result)).toEqual({
        min: [position === "between" ? 3 * scale : 0, 0, 0],
        max: [21 * scale, (position === "between" ? 6 : 3) * scale, (position === "between" ? 8 : 4) * scale]
      });
      expect([...evaluated.diagnostics, ...diagnostics]).toEqual([]);
    });
  }

  test.each([
    ["minkowski(){cube([2,3,4]);}", 25],
    ["minkowski(){cube([2,3,4]);translate([3,0,0])cube([1,3,4]);}", 145],
    ["minkowski(){cube(0);sphere(0);}", 1],
    ["linear_extrude(1)minkowski(){square([2,3]);square([1,3]);}", 19],
    ["linear_extrude(1)minkowski(){square([2,3]);square(0);}", 1],
    ["linear_extrude(1)minkowski(){square(0);square([2,3]);}", 1]
  ] as const)(`preserves Minkowski control %s at scale ${scale}`, async (source, volume) => {
    const diagnostics: Diagnostic[] = [];
    const evaluated = await evaluateScad(`scale(${scale}){${source}translate([20,0,0])cube(1);}`);
    const result = await buildGeometry(evaluated.scene, { onDiagnostic: diagnostic => diagnostics.push(diagnostic) });
    if (result?.dimension !== 3) throw new Error("Expected a solid");
    expect(meshVolume(result)).toBeCloseTo(volume * scale ** 3, 8);
    expect([...evaluated.diagnostics, ...diagnostics]).toEqual([]);
  });
}

test("retains the dimension of empty 3D children when recovering mixed sums", async () => {
  const diagnostics: Diagnostic[] = [];
  const scene = (await evaluateScad("minkowski(){cube(0);square(3);cube([2,3,4]);}")).scene;
  const result = await buildGeometry(scene, { onDiagnostic: diagnostic => diagnostics.push(diagnostic) });
  if (result?.dimension !== 3) throw new Error("Expected a solid");
  expect(meshVolume(result)).toBeCloseTo(24, 8);
  expect(diagnostics.map(diagnostic => diagnostic.message)).toEqual([
    "Mixing 2D and 3D objects is not supported",
    "Ignoring 2D child object for 3D operation"
  ]);
});
