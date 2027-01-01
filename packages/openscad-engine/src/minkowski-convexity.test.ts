import { expect, test } from "vitest";
import { buildGeometry, evaluateScad, exportCsg, meshVolume } from "./index.js";

// OpenSCAD 2026.11-RC1 accepts both forms without warnings and retains the
// preview convexity in CSG output. It does not change the Minkowski sum.
test.each(["convexity=8", "8"])("accepts minkowski(%s)", async argument => {
  const evaluated = await evaluateScad(`minkowski(${argument}) { cube([2,3,4]); cube(); }`);
  expect(evaluated.diagnostics).toEqual([]);
  expect(await exportCsg(evaluated.scene)).toContain("minkowski(convexity = 8");
  const mesh = await buildGeometry(evaluated.scene);
  if (mesh?.dimension !== 3) throw new Error("Expected a solid");
  expect(meshVolume(mesh)).toBeCloseTo(60, 10);
});

test("still diagnoses parameters that minkowski does not accept", async () => {
  const evaluated = await evaluateScad("minkowski(unrecognized=8) cube();");
  expect(evaluated.diagnostics).toHaveLength(1);
  expect(evaluated.diagnostics[0]!.message).toContain("Unexpected argument");
});
