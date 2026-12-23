import assert from "node:assert/strict";
import { it, mock } from "node:test";
import { parseAvi, probeAvi, serializeAvi } from "./containers/avi.js";
import { parseWav, serializeWav } from "./containers/adapters.js";
import { parseRawAudio, rawAudioAsts } from "./containers/raw-audio.js";
import { MediaBudgetTracker } from "./types.js";

for (const channels of [1, 2]) {
  const pcm = Buffer.alloc(1200 * channels * 2);
  for (let i = 0; i < pcm.length / 2; i++) pcm.writeInt16LE((i * 127) % 65536 - 32768, i * 2);
  const source = parseRawAudio(pcm, "s16le", { sampleRate: 8000, channels, decodeAudio: false });
  const bytes = serializeAvi(source);

  it(`decodes ${channels}-channel AVI PCM16 to exact explicit raw PCM output`, () => {
    const doc = parseAvi(bytes, { decodeAudio: true });
    const raw = rawAudioAsts().find(ast => ast.id === "s16le")!;
    assert.deepEqual(Buffer.from(raw.serialize(doc, { audioCodec: "pcm_s16le" })), pcm);
    const track = doc.tracks[0]!;
    assert.equal(track.decodedAudio!.sampleRate, 8000);
    assert.equal(track.decodedAudio!.channels, channels);
    assert.equal(track.duration, 1200);
    assert.deepEqual(track.samples.map(sample => [sample.dts, sample.duration]), [[0, 512], [512, 512], [1024, 176]]);
  });

  it(`copies ${channels}-channel AVI PCM16 to WAV without decoding`, () => {
    const budget = new MediaBudgetTracker({ maxMemoryBytes: 0 });
    const doc = parseAvi(bytes, { decodeAudio: false, budget });
    assert.equal(doc.tracks[0]!.decodedAudio, undefined);
    assert.equal(budget.getStats().peakMemoryBytes, 0);
    const output = serializeWav(doc, { audioCodec: "copy" });
    const copied = parseWav(output, { decodeAudio: false }).tracks[0]!;
    assert.deepEqual(Buffer.concat(copied.samples.map(sample => sample.data)), pcm);
    assert.equal(copied.codecDescriptions[0]!.channels, channels);
    assert.equal(copied.codecDescriptions[0]!.sampleRate, 8000);
    assert.equal(probeAvi(bytes, { limits: { maxMemoryBytes: 0 } }).streams[0]!.codec_name, "pcm_s16le");
  });

  it(`admits ${channels}-channel AVI PCM16 payload and decoded memory together`, () => {
    const decodedBytes = pcm.length * 4;
    const budget = new MediaBudgetTracker({ maxMemoryBytes: pcm.length + decodedBytes });
    parseAvi(bytes, { budget });
    assert.equal(budget.getStats().peakMemoryBytes, pcm.length + decodedBytes);
    assert.equal(budget.getStats().currentMemoryBytes, decodedBytes);
    assert.throws(() => parseAvi(bytes, { limits: { maxMemoryBytes: pcm.length + decodedBytes - 1 } }), /maxMemoryBytes/);
    const shared = new MediaBudgetTracker({ maxMemoryBytes: pcm.length + decodedBytes });
    shared.allocateMemory(1);
    assert.throws(() => parseAvi(bytes, { budget: shared }), /maxMemoryBytes/);
  });

  it(`checks the caller's CPU budget before decoding ${channels}-channel AVI PCM16`, () => {
    const budget = new MediaBudgetTracker({ maxCpuMs: 1 });
    const clock = mock.method(Date, "now", () => budget.startTimeMs + 2);
    try {
      assert.throws(() => parseAvi(bytes, { budget }), /maxCpuMs/);
    } finally {
      clock.mock.restore();
    }
  });
}
