import assert from "node:assert/strict";
import { it } from "node:test";
import { encodeWav } from "@poe-code/audio-ast";
import { MediaBudgetTracker, MediaLimitExceededError, parseWav } from "./index.js";

for (const frames of [800, 3200, 12800]) {
  for (const decodeAudio of [true, false]) {
    it(`rejects ${frames} PCM frames before allocation or packet creation, decodeAudio=${decodeAudio}`, t => {
      const bytes = encodeWav({ sampleRate: 8000, channels: [new Float64Array(frames).fill(1000 / 32768)] });
      const budget = new MediaBudgetTracker({ maxStreams: 0 });
      t.mock.method(globalThis, "Float32Array", new Proxy(Float32Array, {
        construct() { assert.fail("decoded channels allocated before stream admission"); }
      }));
      t.mock.method(DataView.prototype, "getInt16", () => assert.fail("PCM read before stream admission"));
      const subarray = bytes.subarray.bind(bytes);
      t.mock.method(bytes, "subarray", (start?: number, end?: number) => {
        assert.ok(start === undefined || start < 44, "PCM packet created before stream admission");
        return subarray(start, end);
      });
      assert.throws(() => parseWav(bytes, { decodeAudio, budget }),
        (error: unknown) => error instanceof MediaLimitExceededError && error.limitName === "maxStreams" && error.actualValue === 1);
      assert.equal(budget.getStats().peakMemoryBytes, 0);
    });
  }
}

for (const channels of [1, 2]) {
  it(`counts ${channels}-channel PCM as one stream and preserves exact samples`, () => {
    const input = Array.from({ length: channels }, (_, channel) =>
      Float64Array.from({ length: 800 }, (_, frame) => (frame - 400 + channel) / 32768));
    const bytes = encodeWav({ sampleRate: 8000, channels: input });
    assert.throws(() => parseWav(bytes, { limits: { maxStreams: 0 } }), /maxStreams/);
    const doc = parseWav(bytes, { limits: { maxStreams: 1 } });
    assert.equal(doc.tracks.length, 1);
    assert.deepEqual(doc.tracks[0]!.decodedAudio!.channelData.map(channel => Array.from(channel)),
      input.map(channel => Array.from(channel)));
    assert.equal(parseWav(bytes, { decodeAudio: false, limits: { maxStreams: 1 } }).tracks.length, 1);
  });
}
