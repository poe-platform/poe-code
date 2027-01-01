import { expect, test } from "vitest";
import { buildGeometry, evaluateScad, meshVolume } from "./index.js";
import { booleanMesh } from "./csg.js";
import { GeometryBudget } from "./geometry-budget.js";

test.each(["union", "intersection", "difference"] as const)("bounds %s work when a convex solid strictly contains a detailed surface", async operation => {
  const inner = await buildGeometry((await evaluateScad("color(\"red\")rotate_extrude($fn=32)translate([5,0])circle(1,$fn=16);")).scene);
  const outer = await buildGeometry((await evaluateScad("rotate([13,27,19])cube(30,center=true);")).scene);
  if (inner?.dimension !== 3 || outer?.dimension !== 3) throw new Error("Expected solids");
  for (const [left, right] of [[inner, outer], [outer, inner]] as const) {
    // A hollow result needs both boundaries; it is not a containment shortcut.
    if (operation === "difference" && left === outer) continue;
    const execution = booleanMesh(operation, left, right, new GeometryBudget({ maxOperations: 4_000 }));
    let step;
    do { step = execution.next(); } while (!step.done);
    const result = step.value;
    expect(meshVolume(result)).toBeCloseTo(operation === "union" ? meshVolume(outer) : operation === "intersection" ? meshVolume(inner) : 0, 8);
    if (operation === "intersection") expect(result.faces.every(face => face.color?.[0] === 1 && face.color?.[1] === 0)).toBe(true);
  }
});

test("bounding boxes alone cannot establish containment in a rotated solid", async () => {
  const mesh = await buildGeometry((await evaluateScad("intersection(){rotate([0,0,45])cube(4,center=true);translate([2,2,0])cube(1,center=true);}")).scene);
  if (mesh?.dimension !== 3) throw new Error("Expected a solid");
  expect(meshVolume(mesh)).toBeCloseTo(0, 10);
});

test("a concave container cannot absorb a solid inside its cavity", async () => {
  const mesh = await buildGeometry((await evaluateScad("intersection(){difference(){cube(10,center=true);cube(4,center=true);}cube(2,center=true);}")).scene);
  if (mesh?.dimension !== 3) throw new Error("Expected a solid");
  expect(meshVolume(mesh)).toBeCloseTo(0, 10);
});
