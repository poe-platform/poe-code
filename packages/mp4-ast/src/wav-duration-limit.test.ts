import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { encodeWav } from "@poe-code/audio-ast";
import { parseWav } from "./containers/adapters.js";
import { MediaBudgetTracker } from "./types.js";

for (const count of [800, 3200, 12800]) {
  for (const decodeAudio of [true, false]) {
    it(`checks duration before reading ${count} PCM frames, decodeAudio=${decodeAudio}`, t => {
      const bytes = encodeWav({ sampleRate: 8000, channels: [new Float64Array(count).fill(1000 / 32768)] });
      const subarray = bytes.subarray.bind(bytes);
      bytes.subarray = (start, end) => {
        const data = subarray(start, end);
        if (start === 44) {
          return new Proxy(data, { get() { throw new Error("PCM payload accessed before admission"); } });
        }
        return data;
      };
      t.mock.method(globalThis, "Float32Array", new Proxy(Float32Array, {
        construct() { throw new Error("PCM samples allocated before duration admission"); }
      }));
      assert.throws(() => parseWav(bytes, { decodeAudio, limits: { maxDurationSeconds: 0.01 } }), /maxDurationSeconds/);
    });
  }
}

it("accepts the exact PCM duration and preserves samples, rejecting one extra frame", () => {
  const channels = [Float64Array.from({ length: 800 }, (_, i) => (i - 400) / 32768)];
  const bytes = encodeWav({ sampleRate: 8000, channels });
  const parsed = parseWav(bytes, { limits: { maxDurationSeconds: 0.1 } });
  assert.equal(parsed.durationSeconds, 0.1);
  assert.deepEqual(Array.from(parsed.tracks[0]!.decodedAudio!.channelData[0]!), Array.from(channels[0]!));
  assert.throws(() => parseWav(bytes, { limits: { maxDurationSeconds: 799 / 8000 } }), /maxDurationSeconds/);
  assert.throws(() => parseWav(bytes, { budget: new MediaBudgetTracker({ maxDurationSeconds: 0.01 }) }), /maxDurationSeconds/);
});

for (const seekable of [true, false]) {
  it(`uses admitted data chunks for PCM duration, seekable=${seekable}`, () => {
    const bytes = readFileSync(new URL("./fixtures/wav-multiple-data-gap.wav", import.meta.url));
    const count = seekable ? 3 : 7;
    const parsed = parseWav(bytes, { seekable, limits: { maxDurationSeconds: count / 8000 } });
    assert.deepEqual(Array.from(parsed.tracks[0]!.decodedAudio!.channelData[0]!, value => value * 32768),
      seekable ? [-501, -502, -503] : [101, 102, 103, 104, -501, -502, -503]);
    for (const decodeAudio of [true, false]) {
      assert.throws(() => parseWav(bytes, { seekable, decodeAudio, limits: { maxDurationSeconds: (count - 1) / 8000 } }), /maxDurationSeconds/);
    }
  });
}
