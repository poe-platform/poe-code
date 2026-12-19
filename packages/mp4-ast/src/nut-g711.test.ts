import assert from "node:assert/strict";
import { it } from "node:test";
import { nutAst } from "./containers/nut.js";
import { rawAudioAsts } from "./containers/raw-audio.js";
import { MediaBudgetTracker } from "./types.js";

const ast = nutAst();
const raw = rawAudioAsts().find(plugin => plugin.id === "s16le")!;
// FFmpeg 5.1.4: the first five samples of (733 * i % 16384) - 8192.
for (const [law, tag, encoded, decoded] of [
  ["alaw", "ALAW", [10, 8, 15, 2, 1], [-8064, -7552, -6784, -6016, -5248]],
  ["mulaw", "ULAW", [31, 34, 37, 40, 42], [-8316, -7420, -6652, -5884, -5372]]
] as const) {
  it(`writes interleaved NUT ${law} packets and retains the final partial packet`, () => {
    const input = Buffer.alloc(4097 * 2 * 2);
    for (let i = 0; i < input.length / 2; i++) input.writeInt16LE(733 * (i % 5) - 8192, i * 2);
    const doc = raw.parse(input, { sampleRate: 48000, channels: 2 });
    const bytes = ast.serialize(doc, { audioCodec: `pcm_${law}` });
    const track = ast.parse(bytes).tracks[0]!;
    assert.equal(track.codecDescriptions[0]!.formatFourCC, tag);
    assert.equal(track.codecDescriptions[0]!.sampleRate, 48000);
    assert.equal(track.codecDescriptions[0]!.channels, 2);
    assert.deepEqual(track.samples.map(sample => sample.size), [4096, 4096, 2]);
    assert.deepEqual(track.samples.map(sample => sample.pts), [0, 2048, 4096]);
    assert.deepEqual(track.samples.map(sample => sample.duration), [2048, 2048, 1]);
    assert.equal(track.duration, 4097);
    assert.deepEqual(Buffer.concat(track.samples.map(sample => sample.data)),
      Buffer.from(Array.from({ length: 8194 }, (_, i) => encoded[i % 5]!)));
    for (let ch = 0; ch < 2; ch++) {
      assert.deepEqual(Array.from(track.decodedAudio!.channelData[ch]!, sample => sample * 32768),
        Array.from({ length: 4097 }, (_, i) => decoded[(i * 2 + ch) % 5]!));
    }
    const retained = ast.parse(bytes, { decodeAudio: false });
    assert.equal(retained.tracks[0]!.decodedAudio, undefined);
    assert.deepEqual(ast.serialize(retained, { audioCodec: "copy" }), bytes);
    for (const limits of [{ maxMemoryBytes: 100 }, { maxOutputBytes: 100 },
      { maxSamplesPerTrack: 2 }, { maxDurationSeconds: 4096 / 48000 }]) {
      assert.throws(() => ast.serialize(doc, { audioCodec: `pcm_${law}`, budget: new MediaBudgetTracker(limits) }), /limit/i);
    }
    const budget = new MediaBudgetTracker();
    const expired = new Error("CPU budget expired");
    let packets = 0;
    budget.checkCpu = () => { if (++packets === 3) throw expired; };
    assert.throws(() => ast.serialize(doc, { audioCodec: `pcm_${law}`, budget }), error => error === expired);
  });
}
