import assert from "node:assert/strict";
import { it } from "node:test";
import { encodeWav } from "@poe-code/audio-ast";
import { MediaBudgetTracker, MediaLimitExceededError, parseWav } from "./index.js";

for (const float of [false, true]) {
  for (const bits of float ? [32, 64] as const : [8, 16, 24, 32, 64] as const) {
    for (const channels of [1, 2]) {
      it(`admits ${channels}-channel ${float ? "float" : "integer"} PCM${bits} before allocating or decoding`, t => {
        const frames = 800;
        const input = Array.from({ length: channels }, (_, ch) => new Float64Array(frames).fill(ch ? -0.5 : 0.25));
        const bytes = encodeWav({ sampleRate: 8000, channels: input }, { bitsPerSample: bits, float: float || bits === 64 });
        if (!float && bits === 64) {
          const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
          view.setUint16(20, 1, true);
          for (let i = bytes.length - frames * channels * 8; i < bytes.length; i += 8) {
            view.setBigInt64(i, BigInt(view.getFloat64(i, true) * 2 ** 63), true);
          }
        }
        const memory = frames * channels * (bits === 64 || !float && bits === 32 ? 8 : 4);
        const construct = () => { assert.fail("decoded channels allocated before admission"); };
        const f32 = t.mock.method(globalThis, "Float32Array", new Proxy(Float32Array, { construct }));
        const f64 = t.mock.method(globalThis, "Float64Array", new Proxy(Float64Array, { construct }));
        assert.throws(() => parseWav(bytes, { limits: { maxMemoryBytes: memory - 1 } }),
          (error: unknown) => error instanceof MediaLimitExceededError && error.limitName === "maxMemoryBytes" && error.actualValue === memory);
        assert.equal(parseWav(bytes, { decodeAudio: false, limits: { maxMemoryBytes: 0 } }).tracks[0]!.decodedAudio, undefined);
        f32.mock.restore();
        f64.mock.restore();
        const budget = new MediaBudgetTracker({ maxMemoryBytes: memory });
        const track = parseWav(bytes, { budget }).tracks[0]!;
        assert.deepEqual(track.decodedAudio!.channelData.map(channel => Array.from(channel)), input.map(channel => Array.from(channel)));
        assert.equal(budget.getStats().currentMemoryBytes, memory);
        assert.equal(budget.getStats().peakMemoryBytes, memory);
        assert.ok(track.samples.every(sample => sample.data.buffer === bytes.buffer), "packet views must not charge the input again");
      });
    }
  }
}

it("retains decoded channels in the shared budget across inputs and rejects before sample reads", t => {
  const bytes = encodeWav({ sampleRate: 8000, channels: [new Float64Array(800).fill(1000 / 32768)] });
  const budget = new MediaBudgetTracker({ maxMemoryBytes: 6400 });
  const first = parseWav(bytes, { budget });
  const second = parseWav(bytes, { budget });
  assert.equal(budget.getStats().currentMemoryBytes, 6400);
  t.mock.method(DataView.prototype, "getInt16", () => assert.fail("PCM read before admission"));
  assert.throws(() => parseWav(bytes, { budget }), /maxMemoryBytes/);
  assert.equal(first.tracks[0]!.decodedAudio!.channelData[0]![799], 1000 / 32768);
  assert.equal(second.tracks[0]!.decodedAudio!.channelData[0]![799], 1000 / 32768);
});

for (const frames of [800, 3200, 12800]) {
  it(`rejects ${frames} PCM frames before decoding with a 100-byte allowance`, t => {
    const bytes = encodeWav({ sampleRate: 8000, channels: [new Float64Array(frames).fill(1000 / 32768)] });
    t.mock.method(DataView.prototype, "getInt16", () => assert.fail("PCM read before admission"));
    assert.throws(() => parseWav(bytes, { limits: { maxMemoryBytes: 100 } }), /maxMemoryBytes/);
  });
}
