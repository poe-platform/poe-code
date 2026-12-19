import assert from "node:assert/strict";
import { it } from "node:test";
import { auAst } from "./containers/au.js";
import { MediaBudgetTracker } from "./types.js";

for (const [encoding, bits] of [[23, 4], [24, 4], [25, 3], [26, 5], [0x37323632, 2], [3, 16]] as const) {
  for (const maxCpuMs of [2, 3]) {
    it(`checks the shared AU encoding ${encoding} packet budget at ${maxCpuMs} ms`, t => {
      const size = 32 * bits / 8;
      const bytes = Buffer.alloc(24 + size);
      [0x2e736e64, 24, size, encoding, 8000, 1].forEach((value, index) => bytes.writeUInt32BE(value, index * 4));
      let now = 1000000;
      t.mock.method(Date, "now", () => now);
      const budget = new MediaBudgetTracker({ maxCpuMs });
      now += 3;
      const parse = () => auAst().parse(bytes, { budget, decodeAudio: false });
      if (maxCpuMs === 2) assert.throws(parse, /maxCpuMs/);
      else {
        const track = parse().tracks[0]!;
        assert.equal(track.decodedAudio, undefined);
        assert.deepEqual(track.samples.map(({ size, offset, pts, duration }) => ({ size, offset, pts, duration })),
          [{ size, offset: 24, pts: 0, duration: 32 }]);
      }
    });
  }
}
