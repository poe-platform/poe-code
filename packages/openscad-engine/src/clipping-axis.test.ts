import { expect, test } from "vitest";
import { buildGeometry, evaluateScad, meshVolume } from "./index.js";
import type { Diagnostic } from "./ast.js";
import { GeometryBudget } from "./geometry-budget.js";
import type { Region, Vec2 } from "./mesh.js";
import { booleanRegion } from "./regions.js";

const triangle = "polygon([[-1,0],[97,3],[97,0]]);";
const profiles = [
  `difference(){${triangle}translate([-2,-1])square([2,5]);}`,
  `intersection(){${triangle}translate([0,-1])square([100,5]);}`,
  `intersection(){translate([0,-1])square([100,5]);${triangle}}`
];

test.each([0, 1] as const)("preserves a clipping edge's constant coordinate on axis %i", axis => {
  for (const offset of [0, 1e-9, -0.25, 1e9]) for (const reverse of [false, true]) {
    const region = (points: Vec2[]): Region => ({ dimension: 2, contours: [
      (reverse ? [...points].reverse() : points).map(([x, y]): Vec2 => axis === 0 ? [x + offset, y] : [y, x + offset])
    ] });
    const left = region([[-1, 0], [97, 3], [97, 0]]);
    const right = region([[-2, -1], [0, -1], [0, 4], [-2, 4]]);
    const running = booleanRegion("difference", left, right, new GeometryBudget({}));
    let result = running.next();
    while (!result.done) result = running.next();
    expect(Math.min(...result.value.contours.flat().map(p => p[axis]))).toBe(offset);
  }
});

test.each(profiles)("keeps exact clipping boundaries in %s", async profile => {
  for (const transform of ["", "mirror([1,0])", "mirror([0,1])", "rotate(90)"]) {
    const result = await buildGeometry((await evaluateScad(`${transform}${profile}`)).scene);
    if (result?.dimension !== 2) throw new Error("Expected a clipped profile");
    const axis = transform === "rotate(90)" ? 1 : 0;
    const sign = transform === "mirror([1,0])" ? -1 : 1;
    expect(Math.min(...result.contours.flat().map(p => sign * p[axis])) === 0).toBe(true);
  }
});

// Native OpenSCAD 2026.11-RC1 Manifold accepts the clipped profile and its mirror.
test.each(profiles)("revolves an exactly clipped profile: %s", async profile => {
  for (const transform of ["", "mirror([1,0])"]) {
    const diagnostics: Diagnostic[] = [];
    const result = await buildGeometry((await evaluateScad(`rotate_extrude($fn=16)${transform}${profile}`)).scene,
      { onDiagnostic: diagnostic => diagnostics.push(diagnostic) });
    expect(diagnostics).toEqual([]);
    if (result?.dimension !== 3) throw new Error("Expected a solid");
    // The clipped axis height is 3/98 truncated onto the native planar grid.
    // Integrate the line from that height to z=3 at r=97.
    expect(meshVolume(result)).toBeCloseTo(16 * Math.sin(Math.PI / 8) * 97 ** 2 * (1 + 0.030612237751483917 / 6), 6);
    expect(Math.abs(meshVolume(result) / 57904.63768125866 - 1)).toBeLessThan(1e-6);
  }
});
