import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { it } from "node:test";
import { mkvAst, parseMkv, serializeMkv } from "./containers/mkv.js";
import { parseRawAudio } from "./containers/raw-audio.js";
import { MediaBudgetTracker } from "./types.js";

const pcm = Buffer.alloc(2050);
for (let i = 0; i < 1025; i++) pcm.writeInt16LE((733 * i) % 16384 - 8192, i * 2);
const doc = parseRawAudio(pcm, "s16le", { sampleRate: 8000, channels: 1 });

it("encodes Matroska G.726 with the recorded FFmpeg 5.1.4 ACM header and partial packet", () => {
  const bytes = serializeMkv(doc, { audioCodec: "g726", audioBitrate: 32000 });
  assert.ok(Buffer.from(bytes).includes(Buffer.from("A_MS/ACM")));
  const output = parseMkv(bytes, { decodeAudio: false });
  const track = output.tracks[0]!;
  const codec = track.codecDescriptions[0]!;
  assert.equal(codec.codecName, "adpcm_g726");
  assert.equal(codec.sampleRate, 8000);
  assert.equal(codec.channels, 1);
  assert.equal(codec.bitsPerSample, 4);
  assert.equal(Buffer.from(codec.extraData!).toString("hex"), "45000100401f0000a00f0000010004000000");
  const payload = Buffer.concat(track.samples.map(sample => sample.data));
  assert.equal(payload.length, 513);
  assert.equal(payload.at(-1), 0x20);
  assert.equal(createHash("sha256").update(payload).digest("hex"),
    "ae30f5f72707cae442c46b58e3b68455577f84d786e5329730e1d61a2e2ad37a");
  assert.equal(output.durationSeconds, 0.128);
  assert.equal(track.duration / track.timescale, 0.128);
  const copied = parseMkv(serializeMkv(output, { audioCodec: "copy" }), { decodeAudio: false }).tracks[0]!;
  assert.deepEqual(copied.codecDescriptions, track.codecDescriptions);
  assert.deepEqual(Buffer.concat(copied.samples.map(sample => sample.data)), payload);
  assert.equal(copied.duration, track.duration);
  assert.ok(mkvAst().supportedAudioCodecs.includes("g726"));
});

it("keeps explicit Matroska PCM unchanged", () => {
  const output = parseMkv(serializeMkv(doc, { audioCodec: "pcm_s16le" }));
  assert.equal(output.tracks[0]!.codecDescriptions[0]!.codecName, "pcm_s16le");
  assert.deepEqual(Buffer.concat(output.tracks[0]!.samples.map(sample => sample.data)), pcm);
});

it("checks G.726 partial-byte memory, output and CPU budgets", () => {
  for (const limit of ["maxMemoryBytes", "maxOutputBytes"] as const) {
    assert.throws(() => serializeMkv(doc, { audioCodec: "g726", limits: { [limit]: 512 } }), { limitName: limit });
  }
  const output = serializeMkv(doc, { audioCodec: "g726" });
  assert.equal(serializeMkv(doc, { audioCodec: "g726", limits: { maxOutputBytes: output.length } }).length, output.length);
  assert.throws(() => serializeMkv(doc, { audioCodec: "g726", limits: { maxOutputBytes: output.length - 1 } }), { limitName: "maxOutputBytes" });
  const budget = new MediaBudgetTracker();
  budget.checkCpu = () => { throw new Error("CPU budget exhausted"); };
  assert.throws(() => serializeMkv(doc, { audioCodec: "g726", budget }), /CPU budget/);
});

it("rejects unsupported G.726 channel counts and sample rates", () => {
  assert.throws(() => serializeMkv(parseRawAudio(pcm, "s16le", { sampleRate: 16000 }), { audioCodec: "g726" }), /8000/);
  assert.throws(() => serializeMkv(parseRawAudio(pcm.subarray(0, 2048), "s16le", { sampleRate: 8000, channels: 2 }), { audioCodec: "g726" }), /mono/);
});
