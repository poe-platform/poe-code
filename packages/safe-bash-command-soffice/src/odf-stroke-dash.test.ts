import assert from "node:assert/strict";
import { it } from "node:test";
import { odfStrokeDash } from "./odf-stroke-dash.js";

it("retains hairline fallback for zero and sub-metric relative widths", () => {
  const minimum = 26.95 * 72 / 2540;
  for (const width of [0, 0.001])
    odfStrokeDash({dots1: "1", "dots1-length": "0%", distance: "200%"}, width).forEach((value, index) =>
      assert.ok(Math.abs(value - minimum * (index + 1)) < 1e-12));
});

it("preserves absolute lengths and omitted dot lengths", () => {
  assert.deepEqual(odfStrokeDash({dots1: "1", distance: "4pt"}, 2), [2, 4]);
  assert.deepEqual(odfStrokeDash({dots1: "1", "dots1-length": "8pt", distance: "4pt"}, 2), [8, 4]);
});

it("bounds relative pattern storage", () => {
  assert.equal(odfStrokeDash({dots1: "64", "dots1-length": "100%", distance: "200%"}, 2).length, 128);
  assert.throws(() => odfStrokeDash({dots1: "64", dots2: "1", distance: "200%"}, 2), /at most 64/);
});
