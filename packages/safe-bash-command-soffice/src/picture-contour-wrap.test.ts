import assert from "node:assert/strict";
import {it} from "node:test";
import {pictureContourIntervals} from "./odt-picture-contour.js";

it("keeps only openings clear across the whole line band", () => {
  // A notch widens from x=40..60 to x=20..80 towards the bottom.
  const contour = [[0, 0], [100, 0], [100, 100], [80, 100], [60, 40], [40, 40], [20, 100], [0, 100], [0, 0]].map(([x, y]) => ({x: x!, y: y!}));
  for (const points of [contour, [...contour].reverse()]) {
    assert.deepEqual(pictureContourIntervals(points, 70, 100, true), [[0, 30], [70, 100]]);
    assert.deepEqual(pictureContourIntervals(points, 20, 60, true), [[0, 100]]);
    assert.deepEqual(pictureContourIntervals(points, 70, 100, false), [[0, 100]]);
    assert.deepEqual(pictureContourIntervals(points, -20, -10, true), []);
    assert.deepEqual(pictureContourIntervals(points, -20, 110, true), [[0, 100]]);
  }
});
