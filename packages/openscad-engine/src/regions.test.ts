import { expect, test } from "vitest";
import { evaluateScad } from "./evaluate.js";
import { buildGeometry } from "./geometry.js";
import { GeometryBudget } from "./geometry-budget.js";
import type { Region, Vec2 } from "./mesh.js";
import { booleanRegion, regionArea, unionRegions } from "./regions.js";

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

test.each([8, 32, 128])("unions %i normalized squares on either axis within the same work allowance", count => {
  for (const axis of [0, 1] as const) for (const reverse of [false, true]) {
    const regions: Region[] = Array.from({ length: count }, (_, i) => ({
      dimension: 2, contours: [square(axis === 0 ? 20 * i : 0, axis === 1 ? 20 * i : 0)]
    }));
    if (reverse) regions.reverse();
    const saved = structuredClone(regions);
    const result = finish(unionRegions(regions, new GeometryBudget({ maxOperations: 13 * count })));
    expect(canonical(result)).toEqual(canonical({ dimension: 2, contours: regions.flatMap(region => region.contours) }));
    expect(area(result)).toBe(count);
    expect(regions).toEqual(saved);
  }
});

test.each([8, 32, 128])("unions %i normalized glyphs on either axis within the same work allowance", async count => {
  const glyph = await buildGeometry((await evaluateScad('text("M",size=10,font="Liberation Sans:style=Regular");')).scene);
  if (glyph?.dimension !== 2) throw new Error("Expected text contours");
  for (const axis of [0, 1] as const) {
    const regions: Region[] = Array.from({ length: count }, (_, i) => ({
      dimension: 2, contours: glyph.contours.map(contour => contour.map(([x, y]): Vec2 => [
        x + (axis === 0 ? 20 * i : 0), y + (axis === 1 ? 20 * i : 0)
      ]))
    }));
    const saved = structuredClone(regions);
    const result = finish(unionRegions(regions, new GeometryBudget({ maxOperations: 50 * count })));
    expect(canonical(result)).toEqual(canonical({ dimension: 2, contours: regions.flatMap(region => region.contours) }));
    expect(area(result)).toBeCloseTo(area(glyph) * count, 6);
    expect(regions).toEqual(saved);
  }
});

test("unions preserve separated holes, islands and the existing color order", () => {
  const regions: Region[] = [20, -20, 0].map(y => ({
    dimension: 2,
    contours: [square(0, y, 10), square(1, y + 1, 8).reverse(), square(3, y + 3, 4)],
    color: [1, y === 20 ? 0 : 1, 0, 1]
  }));
  const saved = structuredClone(regions);
  const result = finish(unionRegions(regions, new GeometryBudget({})));
  expect(canonical(result)).toEqual(canonical({ dimension: 2, contours: regions.flatMap(region => region.contours) }));
  expect(area(result)).toBe(156);
  expect(result.color).toEqual(regions[0]!.color);
  expect(regions).toEqual(saved);
});

test.each([
  { name: "overlapping", x: 1, y: 1, size: 2, expectedArea: 7, contours: 1 },
  { name: "edge-touching", x: 2, y: 0, size: 2, expectedArea: 8, contours: 1 },
  { name: "corner-touching", x: 2, y: 2, size: 2, expectedArea: 8, contours: 2 },
  { name: "nested", x: 0.5, y: 0.5, size: 1, expectedArea: 4, contours: 1 }
])("unions $name regions through the boolean operation", ({ x, y, size, expectedArea, contours }) => {
  for (const swap of [false, true]) for (const reverse of [false, true]) {
    const regions: Region[] = [
      { dimension: 2, contours: [square(-10, -20, 2)] },
      { dimension: 2, contours: [square(-10 + (swap ? y : x), -20 + (swap ? x : y), size)] }
    ];
    if (reverse) regions.reverse();
    const saved = structuredClone(regions);
    const result = finish(unionRegions(regions, new GeometryBudget({})));
    expect(area(result)).toBe(expectedArea);
    expect(result.contours).toHaveLength(contours);
    expect(result.contours.every(contour => regionArea(contour) > 0)).toBe(true);
    expect(regions).toEqual(saved);
  }
});

test("separated unions retain work limits, yielding and cancellation", () => {
  const regions: Region[] = Array.from({ length: 512 }, (_, i) => ({ dimension: 2, contours: [square(0, i * 3)] }));
  expect(() => finish(unionRegions(regions, new GeometryBudget({ maxOperations: 100 })))).toThrow("operation limit");
  const controller = new AbortController(), reason = new Error("stop union");
  const running = unionRegions(regions, new GeometryBudget({ signal: controller.signal }));
  expect(running.next().done).toBe(false);
  controller.abort(reason);
  expect(() => running.next()).toThrow(reason);
});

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

// Native OpenSCAD 2026.11-RC1 binary STL has unit-extrusion volume 281.24091763.
test("closes shallow-angle intersections whose floating-point quotients disagree", () => {
  const left: Region = { dimension: 2, contours: [[[9.062095837349379,14.832119738569117],[28.923333,5.499991999999999],[15.61817,27.426222]]] };
  const right: Region = { dimension: 2, contours: [[[5.725978,8.423497],[26.812378199662447,48.93009490571278],[0.8474184175197834,10.963114372792688]]] };
  for (const [a, b] of [[left, right], [right, left]] as const) {
    const result = finish(booleanRegion("union", a, b, new GeometryBudget({})));
    expect(result.contours).toHaveLength(1);
    expect(area(result)).toBeCloseTo(281.2409, 4);
  }
});

test.each([
  { left: [[-17.32050807568877,-10],[0,0],[-19.999977619948844,0.029919918874028895]], right: [[-19.999977619948844,0.029919918874029394],[0,0],[0,20]] },
])("closes touching triangles with independently rounded shared boundaries: $left", ({ left, right }) => {
  const a: Region = { dimension: 2, contours: [left as Vec2[]] }, b: Region = { dimension: 2, contours: [right as Vec2[]] };
  const expected = Math.abs(regionArea(a.contours[0]!)) + Math.abs(regionArea(b.contours[0]!));
  for (const [left, right] of [[a, b], [b, a]]) {
    const result = finish(booleanRegion("union", left!, right!, new GeometryBudget({})));
    expect(area(result)).toBeCloseTo(expected, 8);
  }
});
