import assert from "node:assert/strict";
import { it } from "node:test";
import { odfLineMarker } from "./odf-line-marker.js";

const head = {x: 72, y: 144}, tail = {x: 288, y: 144};
const absolute = "M10 0 C20 0 20 30 10 30 C0 30 0 0 10 0 Z";
for (const [smooth, explicit] of [
  ["M10 0 C20 0 20 30 10 30 S0 0 10 0Z", absolute],
  ["m10 0 c10 0 10 30 0 30 s-10 -30 0 -30z", absolute],
  ["M10 0S20 30 10 30 0 0 10 0Z", "M10 0C10 0 20 30 10 30 C0 30 0 0 10 0Z"],
  ["m10 0s10 30 0 30 -10 -30 0 -30z", "M10 0C10 0 20 30 10 30 C0 30 0 0 10 0Z"],
  ...["M10 30", "L10 30", "H10", "V30", "Z"].map(reset => [
    `M10 0C20 0 20 30 10 30${reset}S0 0 10 0Z`,
    `M10 0C20 0 20 30 10 30${reset}C10 ${reset === "Z" ? 0 : 30} 0 0 10 0Z`
  ])
]) it(`normalizes smooth cubic controls and resets: ${smooth}`, () => {
  for (const centered of [false, true])
    assert.deepEqual(odfLineMarker(smooth!, 12, centered, head, tail), odfLineMarker(explicit!, 12, centered, head, tail));
});

it("counts implicit smooth controls toward the coordinate budget", () => {
  assert.equal(odfLineMarker("M0 0" + "S1 1 0 1".repeat(170), 12, false, head, tail)!.points.length, 171);
  assert.throws(() => odfLineMarker("M0 0" + "S1 1 0 1".repeat(171), 12, false, head, tail), {message: "ODF marker point limit exceeded"});
});

for (const path of ["M0 0S1 2 3", "M0 0S1e309 0 0 1", "M1e308 0s1e308 0 0 1", "M0 0C0 0 -1e308 0 1e308 1S0 0 0 0", "S1 0 0 1"])
it(`rejects invalid smooth geometry: ${path}`, () => {
  assert.throws(() => odfLineMarker(path, 12, false, head, tail));
});

for (const path of ["m10 0 c10 0 10 30 0 30 -10 0 -10 -30 0 -30z", "M10 0C2e1 0 20 30 10 30 0 30 0 0 10 0Z"])
it(`preserves cubic controls for relative and implicit coordinates: ${path}`, () => {
  assert.deepEqual(odfLineMarker(path, 12, false, head, tail), odfLineMarker(absolute, 12, false, head, tail));
});

it("scales a single cubic using both internal quadratic extrema, without flattening", () => {
  // x(t) = 30t(1-t)(1-2t) has extrema +/-5/sqrt(3); y(t) = 30t.
  const marker = odfLineMarker("M0 0 C10 10 -10 20 0 30Z", 12, false, head, tail)!;
  assert.equal(marker.points.length, 2);
  assert.equal(marker.points[1]!.controls!.length, 2);
  assert.ok(Math.abs(marker.inset - (36 * Math.sqrt(3) - 0.8)) < 1e-10);
  assert.ok(Math.abs(marker.points[1]!.x - (72 + 36 * Math.sqrt(3))) < 1e-10);
});

it("rotates cubic controls and centered docking with the line", () => {
  const marker = odfLineMarker(absolute, 12, true, {x: 100, y: 200}, {x: 100, y: 0})!;
  assert.ok(Math.abs(marker.inset - 11.2) < 1e-10);
  const points = marker.points.flatMap(point => [point, ...point.controls ?? []]);
  const expected = [[100, 212], [100, 188], [92, 212], [92, 188], [100, 212], [108, 188], [108, 212]];
  for (const [index, point] of points.entries()) {
    assert.ok(Math.abs(point.x - expected[index]![0]!) < 1e-10);
    assert.ok(Math.abs(point.y - expected[index]![1]!) < 1e-10);
  }
});

it("counts both cubic controls toward the retained coordinate budget", () => {
  const allowed = odfLineMarker("M0 0" + "C1 0 1 1 0 1".repeat(170), 12, false, head, tail)!;
  assert.equal(allowed.points.length, 171);
  assert.throws(() => odfLineMarker("M0 0" + "C1 0 1 1 0 1".repeat(171), 12, false, head, tail), {message: "ODF marker point limit exceeded"});
});

for (const path of ["M0 0C1 2 3 4 5", "M0 0C1e309 0 1 1 0 1", "M1e308 0c1e308 0 1 1 0 1", "C1 0 1 1 0 1", "M0 0Q1 2 3 4"])
it(`rejects incomplete, nonfinite or unsupported curve geometry: ${path}`, () => {
  assert.throws(() => odfLineMarker(path, 12, false, head, tail));
});

it("starts a cubic after close-path at the subpath origin", () => {
  const closed = odfLineMarker("M10 0L20 30L0 30Zc10 0 10 30 0 30Z", 12, false, head, tail);
  const explicit = odfLineMarker("M10 0L20 30L0 30L10 0c10 0 10 30 0 30Z", 12, false, head, tail);
  assert.deepEqual(closed, explicit);
});
