import { expect, test } from "vitest";
import { booleanRegion, regionArea } from "./regions.js";
import { GeometryBudget } from "./geometry-budget.js";
import type { Region, Vec2 } from "./mesh.js";

function finish<T>(execution: Generator<void, T>): T {
  for (;;) { const result = execution.next(); if (result.done) return result.value; }
}

function circle(x: number): Region {
  return { dimension: 2, contours: [Array.from({ length: 2048 }, (_, i): Vec2 => [x + 10 * Math.cos(i * 2 * Math.PI / 2048), 10 * Math.sin(i * 2 * Math.PI / 2048)])] };
}

test.each(["union", "difference", "intersection"] as const)("keeps detailed circular %s within a bounded geometry budget", operation => {
  const a = circle(0), b = circle(10), radius = 10;
  const overlap = 2 * radius * radius * Math.acos(0.5) - 5 * Math.sqrt(300);
  const expected = operation === "intersection" ? overlap : (operation === "union" ? 2 : 1) * Math.PI * radius * radius - overlap;
  const result = finish(booleanRegion(operation, a, b, new GeometryBudget({ maxOperations: 1_000_000 })));
  expect(result.contours).toHaveLength(1);
  const area = result.contours.reduce((sum, contour) => sum + regionArea(contour), 0);
  expect(Math.abs(area / expected - 1)).toBeLessThan(1e-5);
});
