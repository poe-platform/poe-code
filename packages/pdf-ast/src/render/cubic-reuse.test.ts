import { expect, it } from "vitest";
import { CubicPoints } from "./cubic.js";

it("starts each cubic independently after complete and interrupted traversals", () => {
  const points = new CubicPoints();
  for (const interrupt of [false, true, false]) {
    points.reset(0, 0, 0, 1000, 1000, 1000, 1000, 0);
    if (interrupt) {
      points.next(); points.next();
      points.return();
      expect(points.next().done).toBe(true);
    } else {
      const large = Array.from(points);
      expect(large.length).toBeGreaterThan(32);
      expect(large.at(-1)).toEqual([1000, 0]);
    }
    expect(Array.from(points.reset(0, 0, 1, 0, 2, .1, 3, 0)))
      .toEqual([[0, 0], [1.5, .05], [3, 0]]);
    expect(points.next().done).toBe(true);
  }
});

it("keeps separate simultaneous traversals and already returned points independent", () => {
  const first = new CubicPoints().reset(0, 0, 1, 0, 2, .1, 3, 0);
  const second = new CubicPoints().reset(4, 5, 5, 5, 6, 5.1, 7, 5);
  const retained = first.next().value;
  expect(second.next().value).toEqual([4, 5]);
  expect(first.next().value).toEqual([1.5, .05]);
  expect(second.next().value).toEqual([5.5, 5.05]);
  Array.from(first.reset(1, 2, 1, 2, 1, 2, 1, 2));
  expect(retained).toEqual([0, 0]);
  expect(second.next().value).toEqual([7, 5]);
});
