import assert from "node:assert/strict";
import { it } from "node:test";
import { odfLineMarker } from "./odf-line-marker.js";

const head = {x: 72, y: 144}, tail = {x: 288, y: 144};
const absolute = "M10 0 A10 15 0 0 1 10 30 A10 15 0 0 1 10 0 Z";
for (const path of ["m10 0a10 15 0 0 1 0 30 10 15 0 0 1 0-30z", "M10 0A10 15 0 0110 30 10 15 0 0110 0Z"])
it(`reads relative, implicit and adjacent arc flags: ${path}`, () => {
  assert.deepEqual(odfLineMarker(path, 12, false, head, tail), odfLineMarker(absolute, 12, false, head, tail));
});
it("retains bounded cubic arc geometry and docks an elliptical marker by its real bounds", () => {
  const marker = odfLineMarker(absolute, 12, false, head, tail)!;
  assert.equal(marker.points.length, 13);
  assert.equal(marker.points.filter(point => point.controls).length, 12);
  assert.ok(Math.abs(marker.inset - 17.2) < 1e-10);
});
it("uses straight lines for zero radii and ignores coincident arc endpoints", () => {
  const polygon = odfLineMarker("M10 0L20 30L0 30Z", 12, false, head, tail);
  assert.deepEqual(odfLineMarker("M10 0A0 15 35 1 1 20 30A10 0 0 0 0 0 30Z", 12, false, head, tail), polygon);
  assert.deepEqual(odfLineMarker("M10 0A10 15 35 1 1 10 0L20 30L0 30Z", 12, false, head, tail), polygon);
});
it("counts generated arc controls toward the retained point budget", () => {
  const allowed = odfLineMarker("M10 0" + "A10 15 0 0 1 10 30 10 15 0 0 1 10 0".repeat(14), 12, false, head, tail)!;
  assert.equal(allowed.points.length, 169);
  assert.throws(() => odfLineMarker("M10 0" + "A10 15 0 0 1 10 30 10 15 0 0 1 10 0".repeat(15), 12, false, head, tail), {message: "ODF marker point limit exceeded"});
});
it("starts a relative arc after close-path at the subpath origin", () => {
  assert.deepEqual(odfLineMarker("M10 0L20 30L0 30Za10 15 0 0 1 0 30Z", 12, false, head, tail),
    odfLineMarker("M10 0L20 30L0 30L10 0a10 15 0 0 1 0 30Z", 12, false, head, tail));
});
for (const path of ["M0 0A10 15 0 2 1 10 30", "M0 0A10 15 0 0 -1 10 30", "M0 0A10 15 0 0 1 10", "M0 0A1e309 15 0 0 1 10 30", "M0 0A1e-320 15 0 0 1 10 30", "M1e308 0a10 15 0 0 1 1e308 30"])
it(`rejects malformed or nonfinite arc geometry: ${path}`, () => {
  assert.throws(() => odfLineMarker(path, 12, false, head, tail));
});

it("resets smooth cubic reflection after both retained and coincident arcs", () => {
  for (const end of ["10 30", "10 0"]) {
    const prefix = `M10 30C20 30 20 0 10 0A10 15 0 0 1 ${end}`;
    assert.deepEqual(odfLineMarker(prefix + "S0 30 10 30Z", 12, false, head, tail),
      odfLineMarker(prefix + `C${end} 0 30 10 30Z`, 12, false, head, tail));
  }
});
