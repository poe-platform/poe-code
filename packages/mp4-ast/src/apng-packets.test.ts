import assert from "node:assert/strict";
import { it } from "node:test";
import fixtures from "./fixtures/apng-packets.json" with { type: "json" };
import { apngAst } from "./containers/apng.js";
import { MediaBudgetTracker } from "./types.js";

// Recorded FFprobe WASM 5.1.4; FFmpeg n7.0.2 apngdec.c includes fcTL and
// every complete data chunk, including sequence numbers and CRCs, but not IEND.
for (const { name, inputHex, packets } of fixtures) {
  it(`retains encoded APNG packets for ${name}`, () => {
    const bytes = Buffer.from(inputHex, "hex");
    const doc = apngAst().parse(bytes);
    const track = doc.tracks[0]!;
    assert.deepEqual(track.samples.map(({ offset, size }) => ({ pos: offset, size })), packets);
    for (const [index, sample] of track.samples.entries()) {
      const expected = packets[index]!;
      assert.deepEqual(sample.data, bytes.subarray(expected.pos, expected.pos + expected.size));
      assert.equal(sample.size, sample.data.length);
      assert.equal(sample.duration, 100000);
    }
    assert.deepEqual(track.decodedVideoFrames!.map(frame => frame.ptsSeconds), [0, 0.1]);
    assert.equal(bytes.toString("hex"), inputHex);
    const result = apngAst().probe(bytes, { showPackets: true });
    assert.deepEqual(result.packets?.map(({ pos, size }) => ({ pos, size })),
      packets.map(({ pos, size }) => ({ pos: String(pos), size: String(size) })));
  });
}

it("keeps APNG packet parsing within memory and CPU limits", () => {
  const bytes = Buffer.from(fixtures[1]!.inputHex, "hex");
  for (const limits of [{ maxMemoryBytes: 1 }, { maxCpuMs: -1 }, { maxSamplesPerTrack: 1 }]) {
    assert.throws(() => apngAst().parse(bytes, { budget: new MediaBudgetTracker(limits) }),
      { name: "MediaLimitExceededError" });
  }
});
