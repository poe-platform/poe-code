import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { amrAst } from "./containers/amr.js";
import { mp4Ast } from "./mp4.js";
import { MediaBudgetTracker } from "./types.js";

// Recorded FFprobe rates for complete frames, without the standalone file header.
for (const [band, header, frameSize, bitRate] of [
  ["nb", 6, 32, "12800"], ["wb", 9, 61, "24400"]
] as const) {
  const input = readFileSync(new URL(`./fixtures/amr-copy-${band}.amr`, import.meta.url));
  for (const frames of [3, 5]) {
    const bytes = input.subarray(0, header + frames * frameSize);
    it(`uses the AMR-${band} stream rate for ${frames} frames on a pipe`, () => {
      const budget = new MediaBudgetTracker({ maxInputBytes: bytes.length, maxMemoryBytes: frames * 128 });
      const result = amrAst().probe(bytes, { seekable: false, budget });
      assert.equal(result.streams[0]!.bit_rate, bitRate);
      assert.equal(result.format.bit_rate, bitRate);
      assert.equal(budget.getStats().decodedFrames, 0);
    });
    it(`preserves the seekable AMR-${band} estimate for ${frames} frames`, () => {
      const result = amrAst().probe(bytes, { seekable: true });
      assert.equal(result.format.bit_rate, String(Math.round(bytes.length * 8 / (frames / 50))));
      assert.deepEqual(amrAst().probe(bytes), result);
    });
  }
  it(`preserves AMR-${band} container estimates in 3GP pipes`, () => {
    const bytes = readFileSync(new URL(`./fixtures/amr-copy-${band}.3gp`, import.meta.url));
    const plugin = mp4Ast();
    const file = plugin.probe(bytes, { seekable: true });
    assert.deepEqual(plugin.probe(bytes, { seekable: false }), file);
    assert.notEqual(file.format.bit_rate, bitRate);
  });
}
