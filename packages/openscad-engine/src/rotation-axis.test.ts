import { expect, test } from "vitest";
import { buildGeometry, evaluateScad, meshBounds, meshVolume } from "./index.js";
import type { Diagnostic } from "./ast.js";

// Recorded with native OpenSCAD 2026.11-RC1: an invalid revolution is empty,
// while raw polygon coordinates snap to the 2^-27 grid before transforms.
test.each([
  "square(2,center=true);",
  "union(){translate([-3,0])square();translate([2,0])square();}",
  "translate([-1e-15,0])square([2,3]);",
  "translate([-1e-9,0])square([2,3]);",
  "mirror([1,0])translate([-1e-9,0])square([2,3]);",
  "translate([-1e-9,0])polygon([[0,0],[2,0],[2,3],[0,3]]);",
  "mirror([1,0])translate([-1e-9,0])polygon([[0,0],[2,0],[2,3],[0,3]]);"
])("recovers an axis-crossing revolution of %s", async profile => {
  const diagnostics: Diagnostic[] = [];
  const scene = (await evaluateScad(`rotate_extrude()${profile}translate([10,0,0])cube();`, { filename: "axis.scad" })).scene;
  const geometry = await buildGeometry(scene, { onDiagnostic: d => diagnostics.push(d) });
  if (geometry?.dimension !== 3) throw new Error("Expected the surviving cube");
  expect(meshVolume(geometry)).toBeCloseTo(1, 10);
  expect(meshBounds(geometry)).toEqual({ min: [10, 0, 0], max: [11, 1, 1] });
  expect(diagnostics).toEqual([{ severity: "error", message: expect.stringContaining("may not lie across the Y axis"), location: expect.objectContaining({ file: "axis.scad", line: 1, column: 1 }) }]);
  const reason = new Error("reject invalid extrusion");
  await expect(buildGeometry(scene, { onDiagnostic: () => { throw reason; } })).rejects.toBe(reason);
});

test.each([1, -1])("snaps numerical axis crossings on side %s", async sign => {
  for (const epsilon of [0, 1e-14, 3e-9, 2 ** -28 * 0.999, 2 ** -28, 4e-9]) {
    const diagnostics: Diagnostic[] = [];
    const scene = (await evaluateScad(`rotate_extrude($fn=16)polygon([[${-sign * epsilon},0],[${2 * sign},0],[${2 * sign},1],[${-sign * epsilon},1]]);`)).scene;
    const geometry = await buildGeometry(scene, { onDiagnostic: d => diagnostics.push(d) });
    if (geometry?.dimension !== 3) throw new Error("Expected a solid mesh");
    if (epsilon < 2 ** -28) {
      expect(meshVolume(geometry)).toBeCloseTo(12.245869835682873, 8);
      expect(diagnostics).toEqual([]);
      expect(geometry.vertices.every(([x, y]) => Math.hypot(x, y) === 0 || Math.hypot(x, y) > 1e-8)).toBe(true);
    } else {
      expect(geometry.faces).toEqual([]);
      expect(diagnostics).toHaveLength(1);
    }
  }
});

test("does not diagnose unused axis crossings in a zero-angle extrusion", async () => {
  const scene = (await evaluateScad("rotate_extrude(angle=0)square(2,center=true);cube();")).scene;
  const diagnostics: Diagnostic[] = [];
  const geometry = await buildGeometry(scene, { onDiagnostic: d => diagnostics.push(d) });
  if (geometry?.dimension !== 3) throw new Error("Expected the surviving cube");
  expect(meshVolume(geometry)).toBeCloseTo(1, 10);
  expect(diagnostics).toEqual([]);
});
