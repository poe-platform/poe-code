import { expect, test } from "vitest";
import { buildGeometry, evaluateScad, meshVolume } from "./index.js";
import type { Diagnostic } from "./ast.js";

// Recorded with OpenSCAD 2026.11-RC1: typed operations ignore incompatible
// direct children in either order. Explicit unions retain their own dimension.
test.each([
  ["linear_extrude(height=2)", "square(2);", "cube();", 2],
  ["rotate_extrude($fn=16)", "translate([2,0])square();", "cube();", 2],
  ["projection()", "cube(3);", "square();", 3],
  ["offset(r=1)", "square(2);", "cube();", 2]
] as const)("filters incompatible direct children of %s", async (operation, valid, invalid, dimension) => {
  const expected = await buildGeometry((await evaluateScad(`${operation}{${valid}}`)).scene);
  if (operation.startsWith("linear") && expected?.dimension === 3) expect(meshVolume(expected)).toBeCloseTo(8, 10);
  for (const children of [invalid + valid, valid + invalid]) {
    const diagnostics: Diagnostic[] = [];
    const scene = (await evaluateScad(`${operation}{${children}}`, { filename: "dimensions.scad" })).scene;
    expect(await buildGeometry(scene, { onDiagnostic: d => diagnostics.push(d) })).toEqual(expected);
    expect(diagnostics).toEqual([{
      severity: "warning", message: `Ignoring ${dimension === 2 ? 3 : 2}D child object for ${dimension}D operation`,
      location: expect.objectContaining({ file: "dimensions.scad", line: 1 })
    }]);
    const reason = new Error("reject invalid dimension");
    await expect(buildGeometry(scene, { onDiagnostic: () => { throw reason; } })).rejects.toBe(reason);
  }
});

test.each(["linear_extrude()", "rotate_extrude()"])("preserves surrounding solids when %s has only a 3D child", async operation => {
  const scene = (await evaluateScad(`${operation}cube();translate([10,0,0])cube();`)).scene;
  const expected = await buildGeometry((await evaluateScad("translate([10,0,0])cube();")).scene);
  expect(await buildGeometry(scene)).toEqual(expected);
  for (const source of [`intersection(){cube();${operation}cube();}`, `difference(){${operation}cube();cube();}`]) {
    expect(await buildGeometry((await evaluateScad(source)).scene)).toBeUndefined();
  }
});

test("keeps explicit mixed unions local to their extrusion child", async () => {
  const diagnostics: Diagnostic[] = [];
  const scene = (await evaluateScad("linear_extrude(height=2)union(){cube();square(2);}")).scene;
  expect(await buildGeometry(scene, { onDiagnostic: d => diagnostics.push(d) })).toBeUndefined();
  expect(diagnostics.map(d => d.message)).toEqual([
    "Mixing 2D and 3D objects is not supported",
    "Ignoring 2D child object for 3D operation",
    "Ignoring 3D child object for 2D operation"
  ]);
});
