import { expect, test } from "vitest";
import { booleanRegion, regionArea } from "./regions.js";
import { GeometryBudget } from "./geometry-budget.js";
import type { Region } from "./mesh.js";

function finish<T>(generator: Generator<void, T>): T {
  for (;;) { const step = generator.next(); if (step.done) return step.value; }
}

test.each(["union", "difference", "intersection"] as const)("closes nearly coincident triangle boundaries in %s", operation => {
  const left: Region = { dimension: 2, contours: [[[11.099999909509286,-0.5999999689138221],[11.100000165573189,0.6000000310861483],[11.000000165573189,0.6000000586816797]]] };
  const right: Region = { dimension: 2, contours: [[[11.199999951902416,-0.5999999839956127],[11.200000090490715,0.6000000160043786],[11.100000090490715,0.6000000310861643]]] };
  for (const [a, b] of [[left, right], [right, left]] as const) {
    const result = finish(booleanRegion(operation, a, b, new GeometryBudget({})));
    expect(result.contours.reduce((sum, contour) => sum + regionArea(contour), 0)).toBeCloseTo(operation === "union" ? 0.12 : operation === "difference" ? 0.06 : 0, 8);
  }
});

test("keeps exact fallback winding, holes and touching components", async () => {
  const { exactBooleanRegion } = await import("./exact-regions.js");
  const nested: Region = { dimension: 2, contours: [[[0,0],[4,0],[4,4],[0,4]],[[1,1],[3,1],[3,3],[1,3]]] };
  const empty: Region = { dimension: 2, contours: [] };
  for (const rule of ["evenodd", "nonzero"] as const) {
    const result = finish(exactBooleanRegion("union", nested, empty, rule, new GeometryBudget({})));
    expect(result.contours.reduce((sum, contour) => sum + regionArea(contour), 0)).toBe(rule === "evenodd" ? 12 : 16);
  }
  const touching: Region = { dimension: 2, contours: [[[0,0],[1,0],[1,1],[0,1]],[[1,1],[2,1],[2,2],[1,2]]] };
  const result = finish(exactBooleanRegion("union", touching, empty, "evenodd", new GeometryBudget({})));
  expect(result.contours).toHaveLength(2);
  expect(result.contours.reduce((sum, contour) => sum + regionArea(contour), 0)).toBe(2);
});

test("accounts for exact arrangement work and storage and preserves cancellation", async () => {
  const { exactBooleanRegion } = await import("./exact-regions.js");
  const left: Region = { dimension: 2, contours: [[[0,0],[4,0],[4,4],[0,4]]] }, right: Region = { dimension: 2, contours: [[[2,2],[6,2],[6,6],[2,6]]] };
  for (const limits of [{ maxOperations: 10 }, { maxVertices: 10 }])
    expect(() => finish(exactBooleanRegion("union", left, right, "evenodd", new GeometryBudget(limits)))).toThrow("limit exceeded");
  const controller = new AbortController(), reason = new Error("stop exact arrangement");
  const execution = exactBooleanRegion("union", left, right, "evenodd", new GeometryBudget({ signal: controller.signal }));
  expect(execution.next().done).toBe(false);
  controller.abort(reason);
  expect(() => execution.next()).toThrow(reason);
});

test("removes exactly collinear subdivisions before rounding an exact boundary", async () => {
  const { exactBooleanRegion } = await import("./exact-regions.js");
  const contour: [number, number][] = [];
  for (let i = 0; i < 32; i++) contour.push([i, 0]);
  for (let i = 0; i < 32; i++) contour.push([32, i]);
  for (let i = 0; i < 32; i++) contour.push([32 - i, 32]);
  for (let i = 0; i < 32; i++) contour.push([0, 32 - i]);
  const result = finish(exactBooleanRegion("union", { dimension: 2, contours: [contour] }, { dimension: 2, contours: [] }, "evenodd", new GeometryBudget({})));
  expect(result.contours).toHaveLength(1);
  expect(result.contours[0]).toHaveLength(4);
  expect(regionArea(result.contours[0]!)).toBe(1024);
});

test.each(["union", "difference", "intersection"] as const)("bounds exact fallback %s work for finely tessellated planar boundaries", async operation => {
  const { exactBooleanRegion } = await import("./exact-regions.js");
  const circles = [0, 10].map(x => ({ dimension: 2 as const, contours: [Array.from({ length: 128 }, (_, i): [number, number] => [x + 10 * Math.cos(i * 2 * Math.PI / 128), 10 * Math.sin(i * 2 * Math.PI / 128)])] }));
  const result = finish(exactBooleanRegion(operation, circles[0]!, circles[1]!, "evenodd", new GeometryBudget({ maxOperations: 600_000 })));
  expect(result.contours).toHaveLength(1);
  const overlap = 200 * Math.acos(0.5) - 5 * Math.sqrt(300);
  const expected = operation === "union" ? 200 * Math.PI - overlap : operation === "difference" ? 100 * Math.PI - overlap : overlap;
  expect(Math.abs(result.contours.reduce((sum, contour) => sum + regionArea(contour), 0) / expected - 1)).toBeLessThan(1e-3);
});
