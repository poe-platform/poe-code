import { expect, test } from "vitest";
import { buildGeometry, evaluateScad, meshVolume, meshBounds } from "./index.js";
import type { Diagnostic } from "./ast.js";

// Recorded with OpenSCAD 2026.11-RC1: nonfinite matrices remove only their
// transformed object. Invalid translation and scalar rotation use identity.
test.each([
  "scale([1/0,1,1])", "scale(1/0)", "mirror([1/0,0,0])", "rotate([1/0,0,0])", "rotate(45,[1/0,0,0])",
  "multmatrix([[1/0,0,0,0],[0,1,0,0],[0,0,1,0]])", "multmatrix([[1,0,0,0],[0,1,0,0],[0,0,1,0],[0,0,0,0]])"
])("drops a nonfinite %s matrix while preserving other solids", async operation => {
  const diagnostics: Diagnostic[] = [];
  const scene = (await evaluateScad(`${operation}cube();translate([10,0,0])cube();`, { filename: "transform.scad" })).scene;
  const geometry = await buildGeometry(scene, { onDiagnostic: d => diagnostics.push(d) });
  if (geometry?.dimension !== 3) throw new Error("Expected the surviving cube");
  expect(meshVolume(geometry)).toBeCloseTo(1, 10);
  expect(meshBounds(geometry)).toEqual({ min: [10, 0, 0], max: [11, 1, 1] });
  expect(diagnostics.at(-1)).toEqual({ severity: "warning", message: "Transformation matrix contains Not-a-Number and/or Infinity - removing object.", location: expect.objectContaining({ file: "transform.scad", line: 1, column: 1 }) });
  expect(diagnostics).toHaveLength(operation === "rotate([1/0,0,0])" ? 2 : 1);
  const reason = new Error("reject invalid transform");
  await expect(buildGeometry(scene, { onDiagnostic: () => { throw reason; } })).rejects.toBe(reason);
});

test.each(["translate([1/0,0,0])", "rotate(1/0)"])("recovers %s as an identity transform", async operation => {
  const diagnostics: Diagnostic[] = [];
  const scene = (await evaluateScad(`${operation}cube();translate([10,0,0])cube();`)).scene;
  const geometry = await buildGeometry(scene, { onDiagnostic: d => diagnostics.push(d) });
  if (geometry?.dimension !== 3) throw new Error("Expected both cubes");
  expect(meshVolume(geometry)).toBeCloseTo(2, 10);
  expect(meshBounds(geometry)).toEqual({ min: [0, 0, 0], max: [11, 1, 1] });
  expect(diagnostics).toEqual([{ severity: "warning", message: expect.stringContaining("parameter"), location: expect.any(Object) }]);
});

test("retains invalid transform emptiness in Boolean operands and planar output", async () => {
  for (const primitive of ["cube();", "square();"]) {
    for (const source of [`intersection(){${primitive}scale(1/0)${primitive}}`, `difference(){scale(1/0)${primitive}${primitive}}`]) {
      expect(await buildGeometry((await evaluateScad(source)).scene)).toBeUndefined();
    }
  }
});
