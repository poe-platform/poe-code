import assert from "node:assert/strict";
import { it } from "node:test";
import { cafAst } from "./containers/caf.js";
import { MediaBudgetTracker } from "./types.js";

for (const channels of [1, 2]) {
  it(`reports CAF PCM frame durations for ${channels} channels without copying audio`, () => {
    const bytes = Buffer.alloc(68 + 4096 + 7 * channels * 2);
    bytes.set(Buffer.from("636166660001000064657363000000000000002040bf4000000000006c70636d000000000000000200000001000000010000001064617461000000000000000400000000", "hex"));
    bytes.writeUInt32BE(channels * 2, 36);
    bytes.writeUInt32BE(channels, 44);
    bytes.writeBigInt64BE(BigInt(bytes.length - 64), 56);
    const budget = new MediaBudgetTracker({ maxInputBytes: bytes.length, maxMemoryBytes: 0, maxSamplesPerTrack: 5 });
    const probe = cafAst().probe(bytes, { showFrames: true, showPackets: true, budget });
    const count = 2048 / channels;
    const expected = [
      { pts: 0, duration: count, duration_time: channels === 1 ? "0.256000" : "0.128000" },
      { pts: count, duration: 7, duration_time: "0.000875" }
    ];
    assert.deepEqual(probe.frames!.map(({ pts, duration, duration_time, nb_samples }) =>
      ({ pts, duration, duration_time, nb_samples })), expected.map(frame => ({ ...frame, nb_samples: frame.duration })));
    assert.deepEqual(probe.packets!.map(({ pts, duration, duration_time }) => ({ pts, duration, duration_time })), expected);
    assert.equal(budget.getStats().peakMemoryBytes, 0);
    const doc = cafAst().parse(bytes, { decodeAudio: false });
    for (const sample of doc.tracks[0]!.samples) assert.equal(sample.data.buffer, bytes.buffer);
    assert.throws(() => cafAst().probe(bytes, { showFrames: true, limits: { maxSamplesPerTrack: 1 } }), /limit/i);
  });
}
