import assert from "node:assert/strict";
import { it } from "node:test";
import { odfLineMarker } from "./odf-line-marker.js";

const head = {x: 0, y: 0}, tail = {x: 0, y: 100};
const cubic = "M10 0 C20 10 20 20 10 30 C0 20 0 10 10 0Z";
for (const path of [
  "M10 0 Q25 15 10 30 Q-5 15 10 0Z",
  "m10 0 q15 15 0 30 q-15 -15 0 -30z",
  "M10 0Q25 15 10 30 -5 15 10 0Z",
  "m10 0q15 15 0 30 -15 -15 0 -30z"
]) for (const centered of [false, true])
it(`retains exact quadratic geometry and docking: ${path}, centered=${centered}`, () => {
  const marker = odfLineMarker(path, 15, centered, head, tail)!;
  assert.deepEqual(marker, odfLineMarker(cubic, 15, centered, head, tail));
  assert.equal(marker.points.length, 3, "quadratic controls are not polygon vertices");
  // The curve spans x=2.5..17.5, not the controls' -5..25; its height is 30.
  assert.equal(marker.inset, centered ? 14 : 29);
});

it("uses an interior quadratic extremum for the docking length", () => {
  const marker = odfLineMarker("M0 0Q15 30 30 0Z", 30, false, head, tail)!;
  assert.equal(marker.inset, 13, "actual height 15 minus width/15 overlap");
  assert.deepEqual(marker.points, [
    {x: -15, y: 0, move: true},
    {x: 15, y: 0, move: false, controls: [{x: -5, y: 20}, {x: 5, y: 20}]}
  ]);
});

for (const [path, explicit] of [
  ["M10 0L20 30L0 30Zq15 15 0 30Z", "M10 0L20 30L0 30L10 0C20 10 20 20 10 30Z"],
  ["M10 0Q25 15 10 30m30 0q15 15 0 30Z", "M10 0C20 10 20 20 10 30M40 30C50 40 50 50 40 60Z"],
  ["M10 0Q25 15 10 30L40 30q15 15 0 30Z", "M10 0C20 10 20 20 10 30L40 30C50 40 50 50 40 60Z"],
  ["M10 0Q25 15 10 30c-10 -10 -10 -20 0 -30Z", cubic],
  ["M10 0Q25 15 10 30S0 10 10 0Z", "M10 0C20 10 20 20 10 30C10 30 0 10 10 0Z"]
]) it(`resets the quadratic segment origin after other path commands: ${path}`, () => {
  assert.deepEqual(odfLineMarker(path!, 15, false, head, tail), odfLineMarker(explicit!, 15, false, head, tail));
});

it("counts both normalized cubic controls toward the coordinate budget", () => {
  assert.equal(odfLineMarker("M0 0" + "Q1 0 0 1".repeat(170), 12, false, head, tail)!.points.length, 171);
  assert.throws(() => odfLineMarker("M0 0" + "Q1 0 0 1".repeat(171), 12, false, head, tail), {message: "ODF marker point limit exceeded"});
});

for (const path of ["Q1 2 3 4", "M0 0Q1 2 3", "M0 0Q1 2 3 4 5", "M0 0Q1e309 0 1 1", "M1e308 0q1e308 0 1 1"])
it(`rejects incomplete or nonfinite quadratic coordinates: ${path}`, () => {
  assert.throws(() => odfLineMarker(path, 12, false, head, tail), /Invalid ODF marker/);
});
