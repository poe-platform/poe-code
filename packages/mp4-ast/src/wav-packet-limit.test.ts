import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { encodeWav } from "@poe-code/audio-ast";
import { parseWav } from "./containers/adapters.js";
import { MediaBudgetTracker, MediaLimitExceededError } from "./types.js";

for (const frames of [800, 3200, 12800]) {
  for (const decodeAudio of [true, false]) {
    it(`admits packet records before reading or allocating ${frames} PCM frames, decodeAudio=${decodeAudio}`, t => {
      const bytes = encodeWav({ sampleRate: 8000, channels: [new Float64Array(frames).fill(1000 / 32768)] });
      const budget = new MediaBudgetTracker({ maxSamplesPerTrack: 0 });
      t.mock.method(DataView.prototype, "getInt16", () => assert.fail("PCM read before packet admission"));
      t.mock.method(globalThis, "Float32Array", new Proxy(Float32Array, {
        construct() { assert.fail("PCM allocated before packet admission"); }
      }));
      assert.throws(() => parseWav(bytes, { decodeAudio, budget }),
        (error: unknown) => error instanceof MediaLimitExceededError && error.limitName === "maxSamplesPerTrack" &&
          error.actualValue === Math.ceil(frames / 512));
      assert.equal(budget.getStats().peakMemoryBytes, 0);
    });
  }
}

for (const [frames, maxSize, packetFrames] of [[800, 1600, 800], [800, undefined, 512], [3200, undefined, 512], [12800, undefined, 512]] as const) {
  it(`preserves PCM values and packet sizes/timestamps at the exact limit for ${frames} frames, maxSize=${maxSize}`, () => {
    const input = Float64Array.from({ length: frames }, (_, i) => (i % 1000 - 500) / 32768);
    const bytes = encodeWav({ sampleRate: 8000, channels: [input] });
    const count = Math.ceil(frames / packetFrames);
    const options = maxSize === undefined ? {} : { maxSize };
    assert.throws(() => parseWav(bytes, { ...options, limits: { maxSamplesPerTrack: count - 1 } }), /maxSamplesPerTrack/);
    const track = parseWav(bytes, { ...options, limits: { maxSamplesPerTrack: count } }).tracks[0]!;
    assert.deepEqual(Array.from(track.decodedAudio!.channelData[0]!), Array.from(input));
    assert.deepEqual(track.samples.map(({ size, offset, dts, pts, duration }) => ({ size, offset, dts, pts, duration })),
      Array.from({ length: count }, (_, i) => ({
        size: Math.min(packetFrames, frames - i * packetFrames) * 2,
        offset: 44 + i * packetFrames * 2,
        dts: i * packetFrames, pts: i * packetFrames,
        duration: Math.min(packetFrames, frames - i * packetFrames)
      })));
    assert.ok(track.samples.every(sample => sample.data.buffer === bytes.buffer));
  });
}

it("counts packet boundaries separately for each PCM data chunk", () => {
  const bytes = readFileSync(new URL("./fixtures/wav-multiple-data-gap.wav", import.meta.url));
  assert.throws(() => parseWav(bytes, { seekable: false, limits: { maxSamplesPerTrack: 1 } }), /maxSamplesPerTrack/);
  assert.equal(parseWav(bytes, { seekable: false, limits: { maxSamplesPerTrack: 2 } }).tracks[0]!.samples.length, 2);
  assert.equal(parseWav(bytes, { limits: { maxSamplesPerTrack: 1 } }).tracks[0]!.samples.length, 1);
});

it("counts a trailing partial PCM frame as a packet and admits an empty track at zero", () => {
  const empty = encodeWav({ sampleRate: 8000, channels: [new Float64Array(0)] });
  assert.equal(parseWav(empty, { limits: { maxSamplesPerTrack: 0 } }).tracks[0]!.samples.length, 0);
  const bytes = encodeWav({ sampleRate: 8000, channels: [new Float64Array(513)] }).subarray(0, 44 + 1025);
  assert.throws(() => parseWav(bytes, { limits: { maxSamplesPerTrack: 1 } }), /maxSamplesPerTrack/);
  assert.equal(parseWav(bytes, { limits: { maxSamplesPerTrack: 2 } }).tracks[0]!.samples.length, 2);
});
