import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { parseWav } from "./containers/adapters.js";
import { it } from "node:test";
import { movAst, parseMp4, serializeMp4 } from "./mp4.js";
import { parseRawAudio } from "./containers/raw-audio.js";
import { MediaBudgetTracker } from "./types.js";

const pcm = Buffer.alloc(2050);
for (let i = 0; i < 1025; i++) pcm.writeInt16LE((733 * i) % 16384 - 8192, i * 2);
const doc = parseRawAudio(pcm, "s16le", { sampleRate: 8000, channels: 1 });

it("writes recorded FFmpeg G.726 MOV payload, tag and exact partial-packet duration", () => {
  const bytes = movAst().serialize(doc, { audioCodec: "g726", audioBitrate: 32000 });
  const track = parseMp4(bytes, { decodeAudio: false }).tracks[0]!;
  assert.equal(track.codecDescriptions[0]!.formatFourCC, "ms\0E");
  assert.equal(track.codecDescriptions[0]!.codecName, "adpcm_g726");
  assert.equal(track.codecDescriptions[0]!.sampleRate, 8000);
  assert.equal(track.codecDescriptions[0]!.channels, 1);
  assert.equal(track.codecDescriptions[0]!.bitsPerSample, 4);
  assert.equal(track.timescale, 8000);
  assert.equal(track.duration, 1025);
  assert.equal(track.samples.length, 1);
  assert.equal(track.samples[0]!.duration, 1025);
  assert.equal(track.samples[0]!.data.length, 513);
  // FFmpeg 5.1.4: 1025 samples, big-endian G.726, final nibble padded with zero.
  assert.equal(createHash("sha256").update(track.samples[0]!.data).digest("hex"),
    "ae30f5f72707cae442c46b58e3b68455577f84d786e5329730e1d61a2e2ad37a");
  assert.deepEqual(parseMp4(movAst().serialize({ ...doc, tracks: [track] }, { audioCodec: "copy" }),
    { decodeAudio: false }).tracks[0]!.samples[0]!.data, track.samples[0]!.data);
});

it("retains PCM MOV and rejects G.726 in MP4 or incompatible audio", () => {
  assert.equal(parseMp4(movAst().serialize(doc, { audioCodec: "pcm_s16le" })).tracks[0]!.codecDescriptions[0]!.codecName, "pcm_s16le");
  assert.throws(() => serializeMp4(doc, { audioCodec: "g726", format: "mp4" }), /G.726.*MOV/);
  assert.throws(() => movAst().serialize(parseRawAudio(pcm, "s16le", { sampleRate: 16000 }), { audioCodec: "g726" }), /8000/);
  assert.throws(() => movAst().serialize(parseRawAudio(pcm.subarray(0, 2048), "s16le", { sampleRate: 8000, channels: 2 }), { audioCodec: "g726" }), /mono/);
});

it("enforces G.726 encoding memory, CPU and MOV output budgets", () => {
  assert.throws(() => movAst().serialize(doc, { audioCodec: "g726", limits: { maxMemoryBytes: 512 } }), { limitName: "maxMemoryBytes" });
  assert.throws(() => movAst().serialize(doc, { audioCodec: "g726", limits: { maxOutputBytes: 512 } }), { limitName: "maxOutputBytes" });
  const budget = new MediaBudgetTracker();
  budget.checkCpu = () => { throw new Error("CPU budget exhausted"); };
  assert.throws(() => movAst().serialize(doc, { audioCodec: "g726", budget }), /CPU budget/);
});

for (const bits of [2, 3, 4, 5]) {
  it(`writes ${bits * 8000} bit/s G.726 across complete and partial MOV packets`, () => {
    const pcm = Buffer.alloc(8192);
    for (let i = 0; i < 4096; i++) pcm.writeInt16LE((i * 331) % 60001 - 30000, i * 2);
    const input = parseRawAudio(pcm, "s16le", { sampleRate: 8000, channels: 1 });
    const output = movAst().serialize(input, { audioCodec: "g726", audioBitrate: bits * 8000 });
    const track = parseMp4(output, { decodeAudio: false }).tracks[0]!;
    const reference = parseWav(readFileSync(new URL(`./fixtures/g726-${bits}.wav`, import.meta.url)), { decodeAudio: false });
    assert.deepEqual(Buffer.concat(track.samples.map(sample => sample.data)),
      Buffer.concat(reference.tracks[0]!.samples.map(sample => sample.data)));
    assert.equal(track.codecDescriptions[0]!.bitsPerSample, bits);
    assert.equal(track.duration, 4096);
    assert.deepEqual(track.samples.map(sample => sample.duration),
      bits === 2 ? [4096] : bits === 3 ? [2736, 1360] : bits === 4 ? [2048, 2048] : [1640, 1640, 816]);
    assert.equal(track.samples.reduce((count, sample) => count + sample.duration, 0), 4096);
  });
}
