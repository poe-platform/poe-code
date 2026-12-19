import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { it } from "node:test";
import { serializeMkv } from "./containers/mkv.js";
import { rawAudioAsts } from "./containers/raw-audio.js";
import { wavpackAst } from "./containers/wavpack.js";
import { MediaBudgetTracker } from "./types.js";
import { encodeWavpackTrack } from "./wavpack-encoder.js";

// Encoded bytes were decoded losslessly by FFmpeg n9.0.2-39-g7adfbe40dc; replay without a native process.
for (const [sampleRate, bits, channels, digest] of [
  [8000, 16, 1, "1b1a74db4ef20d6189cadee396bc44db529e62967f368ba47847627a8b7e0f6a"],
  [8000, 16, 2, "0246c4587d1451fc90ac43ebfef3d1ca91737e9560889a4e0c00270ca2cc75ba"],
  [8000, 24, 1, "5150398fb7c0451fbce3f622b978cff0a2b73022bb5347274943854618569f3e"],
  [8000, 24, 2, "09921e51a5f4f1b6a723529cf2342f9b32f047719652ee547df519e6f168ff9a"],
  [12345, 16, 1, "d924bf547830feaa2ae2cbd0f20d680c72f6861e731e34d334a5cf34d83a2026"],
  [12345, 16, 2, "947cda7499e84eeaefecda41d26eeee8cd6d8d6e54377e306333bcf53e3f0a4b"],
  [12345, 24, 1, "0f274c6f495d9c839b0e2da0f1eaec44a1884dcb20ac902343ae80c8bac28687"],
  [12345, 24, 2, "f1ce6fec4da071c941d79e49f77e4c3d01c4a758e27d34bb278cf92ad099abd1"]
] as const) {
  it(`preserves ${bits}-bit ${channels}-channel PCM at ${sampleRate} Hz across WavPack blocks and a short tail`, () => {
    const frames = 769, width = bits / 8, scale = 2 ** (bits - 1);
    const input = Buffer.alloc(frames * channels * width);
    for (let i = 256; i < frames; i++) for (let ch = 0; ch < channels; ch++) {
      const value = i % 3 === 0 ? -scale : i % 3 === 1 ? scale - 1 : ((i * 31337 + ch * 997) % (scale * 2)) - scale;
      input.writeIntLE(value, (i * channels + ch) * width, width);
    }
    const doc = rawAudioAsts().find(plugin => plugin.id === `s${bits}le`)!.parse(input, { sampleRate, channels });
    const track = encodeWavpackTrack(doc.tracks[0]!, new MediaBudgetTracker());
    assert.deepEqual(track.samples.map(sample => [sample.pts, sample.duration]), [[0, 256], [256, 256], [512, 256], [768, 1]]);
    const output = Buffer.concat(track.samples.map(sample => sample.data));
    const decoded = wavpackAst().parse(output).tracks[0]!.decodedAudio!;
    assert.equal(decoded.sampleRate, sampleRate);
    assert.deepEqual(decoded.channelData, doc.tracks[0]!.decodedAudio!.channelData);
    // The recorded containers predate explicit raw-audio default dispositions.
    // Reproduce their metadata so the digest continues to verify the native-decoded bytes.
    const encoded = sampleRate === 8000 ? output : serializeMkv({
      ...doc, tracks: [{ ...doc.tracks[0]!, disposition: undefined }]
    }, { audioCodec: "wavpack" });
    assert.equal(createHash("sha256").update(encoded).digest("hex"), digest);
  });
}

it("enforces WavPack resource bounds before encoding or returning packets", () => {
  const doc = rawAudioAsts().find(plugin => plugin.id === "s16le")!.parse(new Uint8Array(1028), { sampleRate: 8000, channels: 2 });
  const track = doc.tracks[0]!;
  for (const limits of [{ maxMemoryBytes: 1 }, { maxOutputBytes: 1 }, { maxDurationSeconds: 0.01 }, { maxSamplesPerTrack: 1 }]) {
    assert.throws(() => encodeWavpackTrack(track, new MediaBudgetTracker(limits)), /max/);
  }
  const encoded = encodeWavpackTrack({ ...track, timescale: 1000, samples: [{ ...track.samples[0]!, pts: 125 }] }, new MediaBudgetTracker());
  assert.equal(encoded.timescale, 8000);
  assert.equal(encoded.samples[0]!.pts, 1000);
  assert.throws(() => encodeWavpackTrack({ ...track, decodedAudio: undefined }, new MediaBudgetTracker()), /decoded audio/);
  assert.throws(() => encodeWavpackTrack({ ...track, codecDescriptions: [{ ...track.codecDescriptions[0]!, bitsPerSample: 32 }] }, new MediaBudgetTracker()), /up to 24 bits/);
});
