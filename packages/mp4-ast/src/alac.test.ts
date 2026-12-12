import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { it } from "node:test";
import { rawAudioAsts } from "./containers/raw-audio.js";
import { parseMp4, serializeMp4 } from "./mp4.js";

// Encoded bytes were decoded losslessly by FFmpeg n9.0.2-39-g7adfbe40dc; replay without a native process.
for (const [channels, frames, digest] of [
  [1, 17, "16dd16c7009f521b8c34187a123a1d9a5ab9dbb51a01b4c8cdb39aed55467960"],
  [1, 4096, "78128c7c6092c59549cbf0a82b669b0e34cae19a3d6fee204d28065bf78eb1cb"],
  [1, 8200, "b0972a1b48a9dd7b8a79d730bc79b138a927446ceafe67461f632083270a065d"],
  [2, 17, "8ba3050726bee904c799b0cff67fc9a9ca77f0736036d15ceec2be063c14bedf"],
  [2, 4096, "1d0c677ec6d3752e9459ff6537e6e0669ad8224c1b8c2f7a2f2e3ba3aaf25827"],
  [2, 8200, "10fc93be813ad16ffa9ddc762a2c019e2b203e67eb6a625e8a744e212ae37505"]
] as const) {
  it(`encodes ${frames} PCM frames as ${channels}-channel ALAC matching the recorded lossless encoding`, () => {
    const input = Buffer.alloc(frames * channels * 2);
    for (let i = 0; i < frames * channels; i++) input.writeInt16LE((i * 331) % 65536 - 32768, i * 2);
    const doc = rawAudioAsts().find(plugin => plugin.id === "s16le")!.parse(input, { sampleRate: 8000, channels });
    const output = serializeMp4(doc, { format: "mov", audioCodec: "alac" });
    const parsed = parseMp4(output, { decodeAudio: false });
    assert.equal(parsed.tracks[0]!.codecDescriptions[0]!.codecName, "alac");
    assert.equal(createHash("sha256").update(output).digest("hex"), digest);
    assert.equal(createHash("sha256").update(serializeMp4(parsed, { format: "mov", audioCodec: "copy" })).digest("hex"), digest);
  });
}

it("preserves 24-bit PCM and enforces encoding memory limits", () => {
  const input = Buffer.alloc(5000 * 3);
  for (let i = 0; i < 5000; i++) input.writeIntLE((i * 19937) % 16777216 - 8388608, i * 3, 3);
  const doc = rawAudioAsts().find(plugin => plugin.id === "s24le")!.parse(input, { sampleRate: 48000, channels: 1 });
  assert.throws(() => serializeMp4(doc, { audioCodec: "alac", limits: { maxMemoryBytes: 1 } }), /maxMemoryBytes/);
  const output = serializeMp4(doc, { format: "mp4", audioCodec: "alac" });
  assert.equal(createHash("sha256").update(output).digest("hex"), "54188320fb1e58b5a828bcd5794f9b130488c27e7c61e06efb92a149eacf2316");
});

it("keeps full ALAC packets within the configuration's maximum frame size", () => {
  const doc = rawAudioAsts().find(plugin => plugin.id === "s16le")!.parse(new Uint8Array(4097 * 4), { sampleRate: 8000, channels: 2 });
  const parsed = parseMp4(serializeMp4(doc, { format: "mov", audioCodec: "alac" }), { decodeAudio: false });
  const track = parsed.tracks[0]!;
  const extra = track.codecDescriptions[0]!.extraData!;
  const maximum = new DataView(extra.buffer, extra.byteOffset, extra.byteLength).getUint32(24);
  assert.equal(maximum, 16388);
  assert.deepEqual(track.samples.map(sample => [sample.duration, sample.data.length]), [[4096, maximum], [1, 12]]);
});
