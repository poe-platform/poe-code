import { expect, test } from "vitest";
import { evaluateScad } from "./evaluate.js";
import { buildGeometry } from "./geometry.js";
import { GeometryBudget } from "./geometry-budget.js";
import type { Region, Vec2 } from "./mesh.js";
import { booleanRegion, regionArea } from "./regions.js";

const empty: Region = { dimension: 2, contours: [] };
const square = (x: number, y: number, size = 1): Vec2[] => [[x, y], [x + size, y], [x + size, y + size], [x, y + size]];
const area = (region: Region): number => region.contours.reduce((sum, contour) => sum + regionArea(contour), 0);

function finish<T>(generator: Generator<void, T>): T {
  let result = generator.next();
  while (!result.done) result = generator.next();
  return result.value;
}

function canonical(region: Region): string[] {
  return region.contours.map(contour => {
    let start = 0;
    for (let i = 1; i < contour.length; i++) {
      const a = contour[i]!, b = contour[start]!;
      if (a[0] < b[0] || (a[0] === b[0] && a[1] < b[1])) start = i;
    }
    return JSON.stringify([...contour.slice(start), ...contour.slice(0, start)]);
  }).sort();
}

test.each([8, 32, 128])("normalizes %i separated squares within a linear work allowance", count => {
  for (const layout of ["horizontal", "vertical", "grid"]) {
    const contours = Array.from({ length: count }, (_, i) => square(
      layout === "vertical" ? 0 : 3 * (layout === "grid" ? i % 8 : i),
      layout === "vertical" ? 3 * i : layout === "grid" ? 3 * Math.floor(i / 8) : 0
    )).reverse();
    const input: Region = { dimension: 2, contours };
    const saved = structuredClone(input);
    const result = finish(booleanRegion("union", input, empty, new GeometryBudget({ maxOperations: 120 * count })));
    expect(canonical(result)).toEqual(canonical(input));
    expect(area(result)).toBe(count);
    expect(input).toEqual(saved);
  }
});

test.each([8, 32, 128])("normalizes %i separated glyphs within a linear work allowance", async count => {
  for (const direction of ["ltr", "ttb"]) {
    const input = await buildGeometry((await evaluateScad(`text("${"M".repeat(count)}",size=10,font="Liberation Sans:style=Regular",direction="${direction}");`)).scene);
    if (input?.dimension !== 2) throw new Error("Expected text contours");
    const saved = structuredClone(input);
    const result = finish(booleanRegion("union", input, empty, new GeometryBudget({ maxOperations: 5000 * count })));
    expect(canonical(result)).toEqual(canonical(input));
    expect(area(result)).toBeCloseTo(41.296323465 * count, 6);
    expect(input).toEqual(saved);
  }
});

test.each(["evenodd", "nonzero"] as const)("keeps nested contours together with %s filling", fillRule => {
  for (const reverseHole of [false, true]) {
    const contours: Vec2[][] = [];
    for (let i = 0; i < 8; i++) {
      const hole = square(10 * i + 1, 1, 2);
      contours.push(square(10 * i, 0, 4), reverseHole ? hole.reverse() : hole);
    }
    const result = finish(booleanRegion("union", { dimension: 2, contours }, empty, new GeometryBudget({}), fillRule));
    const hasHoles = fillRule === "evenodd" || reverseHole;
    expect(area(result)).toBe(8 * (hasHoles ? 12 : 16));
    expect(result.contours.filter(contour => regionArea(contour) < 0)).toHaveLength(hasHoles ? 8 : 0);
  }
});

test.each(["union", "difference", "intersection"] as const)("preserves %s across separated overlapping and touching groups", operation => {
  const left: Region = { dimension: 2, contours: [square(0, 0, 2), square(10, 0), square(20, 0), square(30, 0)] };
  const right: Region = { dimension: 2, contours: [square(1, 0, 2), square(11, 0), square(21, 1), square(40, 0)] };
  const result = finish(booleanRegion(operation, left, right, new GeometryBudget({})));
  expect(area(result)).toBe(operation === "union" ? 12 : operation === "difference" ? 5 : 2);
});

test("still normalizes isolated reversed and self-intersecting contours", () => {
  const input: Region = { dimension: 2, contours: [square(0, 0).reverse(), [[10, 0], [12, 2], [10, 2], [12, 0]]] };
  const result = finish(booleanRegion("union", input, empty, new GeometryBudget({})));
  expect(result.contours).toHaveLength(3);
  expect(result.contours.every(contour => regionArea(contour) > 0)).toBe(true);
  expect(area(result)).toBe(3);
});

test("retains the complete profile's tolerance for separated components", () => {
  const input: Region = { dimension: 2, contours: [square(0, 0, 0.001), square(1e9, 0)] };
  const result = finish(booleanRegion("union", input, empty, new GeometryBudget({})));
  expect(canonical(result)).toEqual(canonical({ dimension: 2, contours: [square(1e9, 0)] }));
});

test("bounds partitioning work and observes cancellation", () => {
  const input: Region = { dimension: 2, contours: Array.from({ length: 128 }, (_, i) => square(i * 3, 0)) };
  expect(() => finish(booleanRegion("union", input, empty, new GeometryBudget({ maxOperations: 100 })))).toThrow("operation limit");
  const controller = new AbortController(), reason = new Error("stop normalizing");
  const running = booleanRegion("union", input, empty, new GeometryBudget({ signal: controller.signal }));
  expect(running.next().done).toBe(false);
  controller.abort(reason);
  expect(() => running.next()).toThrow(reason);
});
