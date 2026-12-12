import assert from "node:assert/strict";
import { it } from "node:test";
import { odfLineMarker } from "./odf-line-marker.js";

const head = {x: 72, y: 144}, tail = {x: 288, y: 144};
for (const [smooth, explicit] of [
  ["M10 0Q25 15 10 30T10 60Z", "M10 0Q25 15 10 30Q-5 45 10 60Z"],
  ["m10 0q15 15 0 30t0 30z", "M10 0Q25 15 10 30Q-5 45 10 60Z"],
  ["M10 0Q25 15 10 30T10 60 10 90Z", "M10 0Q25 15 10 30Q-5 45 10 60Q25 75 10 90Z"],
  ["m10 0q15 15 0 30t0 30 0 30z", "M10 0Q25 15 10 30Q-5 45 10 60Q25 75 10 90Z"],
  ["M10 0T20 30 10 60Z", "M10 0L20 30Q30 60 10 60Z"],
  ["m10 0t10 30 -10 30z", "M10 0L20 30Q30 60 10 60Z"],
  ["M10 0Q25 15 10 30T10 60S0 70 10 90Z", "M10 0Q25 15 10 30Q-5 45 10 60C10 60 0 70 10 90Z"],
  ...["M10 30", "L10 30", "H10", "V30", "Z", "C20 30 20 30 10 30", "S20 30 10 30", "A10 15 0 0 1 10 60"].map(reset => [
    `M10 0Q25 15 10 30${reset}T20 60Z`,
    `M10 0Q25 15 10 30${reset}L20 60Z`
  ])
]) for (const centered of [false, true]) for (const start of [false, true])
it(`preserves smooth quadratic curves and resets: ${smooth}, centered=${centered}, start=${start}`, () => {
  const marker = odfLineMarker(smooth!, 12, centered, start ? head : tail, start ? tail : head);
  assert.ok(marker);
  assert.deepEqual(marker, odfLineMarker(explicit!, 12, centered, start ? head : tail, start ? tail : head));
});

it("counts the elevated smooth quadratic controls toward retained storage", () => {
  assert.equal(odfLineMarker("M0 0Q1 0 0 1" + "T0 1".repeat(169), 12, false, head, tail)!.points.length, 171);
  assert.throws(() => odfLineMarker("M0 0Q1 0 0 1" + "T0 1".repeat(170), 12, false, head, tail), {message: "ODF marker point limit exceeded"});
  assert.throws(() => odfLineMarker("M0 0" + "T0 1".repeat(1024), 12, false, head, tail), {message: "ODF marker path limit exceeded"});
});

for (const path of [
  "T1 2", "M0 0T", "M0 0T1", "M0 0T1 2 3", "M0 0T1e 2", "M0 0T1e309 0",
  "M1e308 0t1e308 1", "M0 0Q-1e308 0 1e308 1T0 0"
]) it(`rejects malformed or nonfinite smooth quadratic coordinates: ${path}`, () => {
  assert.throws(() => odfLineMarker(path, 12, false, head, tail), /Invalid ODF marker/);
});
