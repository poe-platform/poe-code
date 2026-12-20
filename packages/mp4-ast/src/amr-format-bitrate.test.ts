import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { amrAst } from "./containers/amr.js";
import { MediaBudgetTracker } from "./types.js";

// Recorded FFprobe format rates include the standalone header and truncate to bits/s.
for (const [band, header, frameSize, frames, bitRate] of [
  ["nb", 6, 32, 7, "13142"],
  ["wb", 9, 61, 17, "24611"],
  ["nb", 6, 32, 3, "13600"],
  ["wb", 9, 61, 3, "25600"]
] as const) {
  it(`reports the whole-bit AMR-${band} format rate for ${frames} frames`, () => {
    const fixture = readFileSync(new URL(`./fixtures/amr-copy-${band}.amr`, import.meta.url));
    const bytes = new Uint8Array(header + frames * frameSize);
    bytes.set(fixture.subarray(0, header));
    const availableFrames = (fixture.length - header) / frameSize;
    for (let index = 0; index < frames; index++) {
      const offset = header + (index % availableFrames) * frameSize;
      bytes.set(fixture.subarray(offset, offset + frameSize), header + index * frameSize);
    }
    for (const seekable of [undefined, true]) {
      const budget = new MediaBudgetTracker({ maxInputBytes: bytes.length, maxMemoryBytes: frames * 128 });
      const result = amrAst().probe(bytes, { seekable, budget });
      assert.equal(result.format.bit_rate, bitRate);
      assert.equal(result.format.duration, (frames / 50).toFixed(6));
      assert.equal(result.format.size, String(bytes.length));
      assert.equal(budget.getStats().peakMemoryBytes, frames * 128);
      assert.equal(budget.getStats().decodedFrames, 0);
    }
  });
}
