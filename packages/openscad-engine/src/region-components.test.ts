import { expect, test } from "vitest";
import { GeometryBudget } from "./geometry-budget.js";
import type { Region, Vec2 } from "./mesh.js";
import { booleanRegion, regionArea } from "./regions.js";

// Staggered disjoint islands overlap in each axis projection, so splitting
// only at gaps along one axis sends the entire grid through one arrangement.
test("normalizes staggered islands within a bounded geometry budget", () => {
  const contours: Vec2[][] = [];
  for (let row = 0; row < 12; row++) for (let column = 0; column < 12; column++) {
    const x = 3 * column + row % 3, y = 3 * row - column % 3;
    contours.push([[x,y], [x+1.1,y], [x+1.1,y+1.1], [x,y+1.1]]);
  }
  const input: Region = { dimension: 2, contours };
  const run = booleanRegion("union", input, { dimension: 2, contours: [] }, new GeometryBudget({ maxOperations: 30_000 }));
  let result = run.next();
  while (!result.done) result = run.next();
  expect(result.value.contours).toHaveLength(144);
  expect(result.value.contours.reduce((sum, c) => sum + regionArea(c), 0)).toBeCloseTo(144 * 1.1 ** 2, 8);
});
