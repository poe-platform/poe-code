import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {test} from "node:test";
import {pngPasses} from "./png.js";

for (const line of readFileSync(new URL("../tests/fixtures/png-passes.txt", import.meta.url), "utf8").trim().split("\n").filter(line => !line.startsWith("#"))) {
  test(`PNG passes: ${line.split(";")[0]}`, () => {
    const [header, ...expected] = line.split(";").map(field => field.trim().split(" ").map(Number));
    assert.deepEqual(pngPasses(header![0]!, header![1]!, !!header![2]), expected.map(([x, y, dx, dy, width, height]) => ({x, y, dx, dy, width, height})));
  });
}

test("rejects PNG dimensions that would wrap through the Wasm boundary", () => {
  for (const dimension of [-1, 1.5, NaN, Infinity, 0x100000000]) {
    assert.throws(() => pngPasses(dimension, 1, true), RangeError);
    assert.throws(() => pngPasses(1, dimension, true), RangeError);
  }
});
