import assert from "node:assert/strict";
import { it } from "node:test";
import { MediaBudgetTracker } from "@poe-code/mp4-ast";
import { convolve } from "./convolve.js";

function frame(width = 8, height = 8, impulse = false) {
  const size = width * height, data = new Uint8Array(size * 4);
  const pixels = impulse ? new Uint8Array(size * 3) : Uint8Array.from({ length: size * 3 }, (_, i) => i % 256);
  if (impulse) {
    pixels[height / 2 * width + width / 2 + 1] = 1;
    pixels[size + (height / 2 + 1) * width + width / 2] = 255;
  }
  return { width, height, data, ptsSeconds: 0, durationSeconds: 0.25, keyframe: true,
    native: { pixels, rgba: data, width, height, format: 5, colorspace: 5, fullRange: 0 } };
}

it("holds independent first impulses, normalizes their mass, and preserves disabled planes and timing", async () => {
  const source = frame(), kernel = frame(8, 8, true);
  const before = [source.native.pixels.slice(), kernel.native.pixels.slice()];
  const main = [source, { ...source, ptsSeconds: 0.25 }];
  const output = await convolve([main, [kernel, { ...frame(2, 2), ptsSeconds: 0.25 }]],
    "planes=3:impulse=first:noise=1", new MediaBudgetTracker(), undefined, "deconvolve");
  for (const [index, result] of output.entries()) {
    assert.equal(result.ptsSeconds, main[index]!.ptsSeconds);
    assert.equal(result.durationSeconds, 0.25);
    assert.equal(result.native!.rgba, result.data);
    assert.notEqual(result.native!.pixels, source.native.pixels);
    for (let y = 0; y < 8; y++) for (let x = 0; x < 8; x++) {
      assert.equal(result.native!.pixels[y * 8 + x], Math.trunc(source.native.pixels[y * 8 + (x + 1) % 8]! / 2));
      assert.equal(result.native!.pixels[64 + y * 8 + x], Math.trunc(source.native.pixels[64 + ((y + 1) % 8) * 8 + x]! / 2));
      assert.equal(result.native!.pixels[128 + y * 8 + x], source.native.pixels[128 + y * 8 + x]);
    }
  }
  assert.notEqual(output[0]!.native!.pixels, output[1]!.native!.pixels);
  assert.deepEqual([source.native.pixels, kernel.native.pixels], before);
});
