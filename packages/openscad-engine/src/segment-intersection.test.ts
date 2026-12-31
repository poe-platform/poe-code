import { expect, test } from "vitest";
import { exactIntersection } from "./segment-intersection.js";

test.each([1e-200, 1, 1e200])("retains intersection parameters when determinants overflow or underflow at scale %s", size => {
  expect(exactIntersection([0, 0], [size, size], [0, size], [size, 0])).toEqual([0.5, 0.5]);
  expect(exactIntersection([size, size], [0, 0], [size, 0], [0, size])).toEqual([0.5, 0.5]);
  expect(exactIntersection([0, 0], [size, size], [0, size], [size, 2 * size])).toBeUndefined();
});

test("retains out-of-segment intersections for the caller to reject", () => {
  expect(exactIntersection([0, 0], [1, 0], [2, 1], [2, 2])).toEqual([2, -1]);
  expect(exactIntersection([0, 0], [0, 0], [0, 0], [0, 0])).toBeUndefined();
});
